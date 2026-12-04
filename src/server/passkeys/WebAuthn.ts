/**
 * Laravel\Passkeys\Support\WebAuthn and the web-auth/webauthn-lib pieces it wraps
 * (vendor/web-auth/webauthn-lib 5.3): the JSON shapes PHP writes and reads, and the
 * registration/authentication ceremonies (signature and attestation checks go through
 * @simplewebauthn/server).
 *
 * Shapes (checked against the oracle in tests/Feature/Auth/PasskeyWebAuthn.test.ts):
 * - CredentialRecord JSON, stored in `passkeys.credential` (CredentialRecordDenormalizer):
 *   publicKeyCredentialId, type, transports, attestationType, trustPath, aaguid,
 *   credentialPublicKey, userHandle, counter, otherUI, backupEligible, backupStatus,
 *   uvInitialized, in that order, null keys dropped, binary as unpadded base64url.
 * - Options: `toJson` (stored in the session) keeps nulls nested inside
 *   authenticatorSelection; `toBrowserArray` (sent to the browser) drops them.
 * - A failed ceremony check is an AuthenticatorResponseVerificationException, which
 *   nothing catches in PHP: it answers 500.
 */
import crypto from 'node:crypto';
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { decodeAttestationObject, parseAuthenticatorData, type ParsedAuthenticatorData } from '@simplewebauthn/server/helpers';
import { Passkeys } from './Passkeys';

// ------------------------------------------------------------------ base64

/** ParagonIE Base64UrlSafe::encodeUnpadded. */
export function b64uEncode(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString('base64url');
}

/** Base64UrlSafe::decodeNoPadding: strict, no `=`. */
export function b64uDecodeNoPadding(value: unknown): Buffer {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
        throw new InvalidDataException('Invalid base64url data');
    }
    return Buffer.from(value, 'base64url');
}

/** Webauthn\Util\Base64::decode: base64url (padded or not), else standard base64. */
export function b64Decode(value: unknown): Buffer {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_\-+/]*={0,2}$/.test(value) || value.replace(/=+$/, '').length % 4 === 1) {
        throw new InvalidDataException('Invalid data submitted');
    }
    return Buffer.from(value, 'base64');
}

/** Webauthn\Exception\InvalidDataException: bad input while deserialising. */
export class InvalidDataException extends Error {}

/** Webauthn\Exception\AuthenticatorResponseVerificationException: a ceremony check failed (HTTP 500 in PHP). */
export class AuthenticatorResponseVerificationException extends Error {
    static phpClass = 'Webauthn\\Exception\\AuthenticatorResponseVerificationException';
}

// ------------------------------------------------------------------ options

export interface PublicKeyCredentialDescriptor {
    type: string;
    id: Buffer;
    transports: string[];
}

export interface AuthenticatorSelectionCriteria {
    authenticatorAttachment: string | null;
    userVerification: string;
    residentKey: string | null;
    requireResidentKey: boolean;
}

export interface PublicKeyCredentialCreationOptions {
    kind: 'creation';
    rp: { id: string | null; name: string };
    user: { id: Buffer; name: string; displayName: string };
    challenge: Buffer;
    pubKeyCredParams: { type: string; alg: number }[];
    authenticatorSelection: AuthenticatorSelectionCriteria | null;
    attestation: string | null;
    excludeCredentials: PublicKeyCredentialDescriptor[];
    timeout: number | null;
    hints: string[];
}

export interface PublicKeyCredentialRequestOptions {
    kind: 'request';
    challenge: Buffer;
    rpId: string | null;
    allowCredentials: PublicKeyCredentialDescriptor[];
    userVerification: string | null;
    timeout: number | null;
    hints: string[];
}

type Json = Record<string, unknown>;

const withoutNulls = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

function descriptorJson(d: PublicKeyCredentialDescriptor): Json {
    return { type: d.type, id: b64uEncode(d.id), ...(d.transports.length ? { transports: d.transports } : {}) };
}

/** PublicKeyCredentialOptionsDenormalizer::normalize. `skipNulls` is toBrowserArray's SKIP_NULL_VALUES. */
function normalizeOptions(options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions, skipNulls: boolean): Json {
    const common: Json = {
        challenge: b64uEncode(options.challenge),
        timeout: options.timeout,
        extensions: null,
        hints: options.hints.length === 0 ? null : options.hints,
    };
    if (options.kind === 'creation') {
        const selection = options.authenticatorSelection;
        const selectionJson =
            selection === null
                ? null
                : {
                      requireResidentKey: selection.requireResidentKey,
                      authenticatorAttachment: selection.authenticatorAttachment,
                      userVerification: selection.userVerification,
                      residentKey: selection.residentKey,
                  };
        return withoutNulls({
            ...common,
            rp: skipNulls ? withoutNulls({ id: options.rp.id, name: options.rp.name }) : { id: options.rp.id, name: options.rp.name },
            user: { id: b64uEncode(options.user.id), name: options.user.name, displayName: options.user.displayName },
            pubKeyCredParams: options.pubKeyCredParams.map((p) => ({ type: p.type, alg: p.alg })),
            authenticatorSelection: selectionJson === null ? null : skipNulls ? withoutNulls(selectionJson) : selectionJson,
            attestation: options.attestation,
            excludeCredentials: options.excludeCredentials.map(descriptorJson),
        });
    }
    return withoutNulls({
        ...common,
        rpId: options.rpId,
        allowCredentials: options.allowCredentials.map(descriptorJson),
        userVerification: options.userVerification,
    });
}

function descriptorsFrom(value: unknown): PublicKeyCredentialDescriptor[] {
    if (!Array.isArray(value)) return [];
    return value.map((d: Json) => ({
        type: String(d.type ?? 'public-key'),
        id: b64uDecodeNoPadding(d.id),
        transports: Array.isArray(d.transports) ? d.transports.map(String) : [],
    }));
}

function optionsFromJson(json: string, kind: 'creation' | 'request'): PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions {
    const data = JSON.parse(json) as Json;
    const challenge = 'challenge' in data ? b64uDecodeNoPadding(data.challenge) : Buffer.alloc(0);
    const timeout = typeof data.timeout === 'number' ? data.timeout : null;
    const hints = Array.isArray(data.hints) ? data.hints.map(String) : [];
    if (kind === 'request') {
        return {
            kind,
            challenge,
            rpId: typeof data.rpId === 'string' ? data.rpId : null,
            allowCredentials: descriptorsFrom(data.allowCredentials),
            userVerification: typeof data.userVerification === 'string' ? data.userVerification : null,
            timeout,
            hints,
        };
    }
    const rp = (data.rp ?? {}) as Json;
    const user = (data.user ?? {}) as Json;
    const sel = data.authenticatorSelection as Json | undefined;
    return {
        kind,
        rp: { id: typeof rp.id === 'string' ? rp.id : null, name: String(rp.name ?? '') },
        user: { id: b64Decode(user.id ?? ''), name: String(user.name ?? ''), displayName: String(user.displayName ?? '') },
        challenge,
        pubKeyCredParams: Array.isArray(data.pubKeyCredParams) ? data.pubKeyCredParams.map((p: Json) => ({ type: String(p.type), alg: Number(p.alg) })) : [],
        authenticatorSelection:
            sel === undefined || sel === null
                ? null
                : {
                      authenticatorAttachment: typeof sel.authenticatorAttachment === 'string' ? sel.authenticatorAttachment : null,
                      userVerification: typeof sel.userVerification === 'string' ? sel.userVerification : 'preferred',
                      residentKey: typeof sel.residentKey === 'string' ? sel.residentKey : null,
                      requireResidentKey: sel.requireResidentKey === true,
                  },
        attestation: typeof data.attestation === 'string' ? data.attestation : null,
        excludeCredentials: descriptorsFrom(data.excludeCredentials),
        timeout,
        hints,
    };
}

// ------------------------------------------------------------------ credentials from the browser

export interface CollectedClientData {
    raw: Buffer;
    type: string;
    challenge: Buffer;
    origin: string;
    topOrigin: string | null;
    crossOrigin: boolean;
}

export interface AuthenticatorAttestationResponse {
    kind: 'attestation';
    clientDataJSON: CollectedClientData;
    attestationObject: { raw: Buffer; fmt: string; authData: Buffer; parsedAuthData: ParsedAuthenticatorData };
    transports: string[];
}

export interface AuthenticatorAssertionResponse {
    kind: 'assertion';
    clientDataJSON: CollectedClientData;
    authenticatorData: Buffer;
    parsedAuthData: ParsedAuthenticatorData;
    signature: Buffer;
    userHandle: Buffer | null;
}

/** Webauthn\PublicKeyCredential, plus the browser JSON it came from (for simplewebauthn). */
export interface PublicKeyCredential {
    type: string;
    rawId: Buffer;
    response: AuthenticatorAttestationResponse | AuthenticatorAssertionResponse;
    json: Json;
}

/** CollectedClientDataDenormalizer + CollectedClientData::__construct. */
function clientDataFrom(raw: Buffer): CollectedClientData {
    const data = JSON.parse(raw.toString('utf8')) as Json;
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new InvalidDataException('Invalid JSON data.');
    if (typeof data.type !== 'string' || data.type === '') throw new InvalidDataException('Invalid parameter "type".');
    if (typeof data.challenge !== 'string' || data.challenge === '') throw new InvalidDataException('Invalid parameter "challenge".');
    if (typeof data.origin !== 'string' || data.origin === '') throw new InvalidDataException('Invalid parameter "origin".');
    return {
        raw,
        type: data.type,
        challenge: b64uDecodeNoPadding(data.challenge),
        origin: data.origin,
        topOrigin: typeof data.topOrigin === 'string' ? data.topOrigin : null,
        crossOrigin: data.crossOrigin === true,
    };
}

/** WebAuthn::fromJson($json, PublicKeyCredential::class). Throws on anything malformed. */
export function publicKeyCredentialFromJson(input: unknown): PublicKeyCredential {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new InvalidDataException('Invalid credential');
    const data = input as Json;
    const id = b64uDecodeNoPadding(data.id);
    const rawId = b64Decode(data.rawId);
    if (!equalBytes(id, rawId)) throw new InvalidDataException('Invalid ID');
    const r = data.response;
    if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new InvalidDataException('Unable to create the response object');
    const res = r as Json;
    let response: AuthenticatorAttestationResponse | AuthenticatorAssertionResponse;
    if ('attestationObject' in res) {
        const clientDataJSON = clientDataFrom(b64uDecodeNoPadding(res.clientDataJSON));
        const raw = b64Decode(res.attestationObject);
        const decoded = decodeAttestationObject(new Uint8Array(raw));
        const authData = decoded.get('authData');
        if (!(authData instanceof Uint8Array)) throw new InvalidDataException('Invalid attestation object. Missing "authData" field.');
        const fmt = decoded.get('fmt');
        const attStmt = decoded.get('attStmt') as unknown;
        // Only NoneAttestationStatementSupport is registered (WebAuthn::attestationStatementSupportManager).
        if (fmt !== 'none') throw new InvalidDataException(`The attestation statement format "${String(fmt)}" is not supported.`);
        if (attStmt !== undefined && !(attStmt instanceof Map && attStmt.size === 0)) throw new InvalidDataException('Invalid attestation object');
        response = {
            kind: 'attestation',
            clientDataJSON,
            attestationObject: { raw, fmt, authData: Buffer.from(authData), parsedAuthData: parseAuthenticatorData(authData) },
            transports: Array.isArray(res.transports) ? res.transports.map(String) : [],
        };
    } else if ('signature' in res) {
        const authenticatorData = b64Decode(res.authenticatorData);
        const signature = b64Decode(res.signature);
        const clientDataJSON = clientDataFrom(b64uDecodeNoPadding(res.clientDataJSON));
        const handle = res.userHandle;
        response = {
            kind: 'assertion',
            clientDataJSON,
            authenticatorData,
            parsedAuthData: parseAuthenticatorData(new Uint8Array(authenticatorData)),
            signature,
            userHandle: handle !== '' && handle !== null && handle !== undefined ? b64Decode(handle) : null,
        };
    } else {
        throw new InvalidDataException('Unable to create the response object');
    }
    return { type: String(data.type), rawId, response, json: data };
}

// ------------------------------------------------------------------ CredentialRecord

export type TrustPath = { kind: 'empty' } | { kind: 'certificate'; x5c: string[] };

/** Webauthn\CredentialRecord. */
export interface CredentialRecord {
    publicKeyCredentialId: Buffer;
    type: string;
    transports: string[];
    attestationType: string;
    trustPath: TrustPath;
    aaguid: string;
    credentialPublicKey: Buffer;
    userHandle: Buffer;
    counter: number;
    otherUI: Json | null;
    backupEligible: boolean | null;
    backupStatus: boolean | null;
    uvInitialized: boolean | null;
}

const EMPTY_TRUST_PATH = 'Webauthn\\TrustPath\\EmptyTrustPath';

/** TrustPathDenormalizer::denormalize. */
function trustPathFrom(data: unknown): TrustPath {
    if (data !== null && typeof data === 'object' && !Array.isArray(data) && Array.isArray((data as Json).x5c)) {
        return { kind: 'certificate', x5c: ((data as Json).x5c as unknown[]).map(String) };
    }
    if ((Array.isArray(data) && data.length === 0) || (data !== null && typeof data === 'object' && Object.keys(data).length === 0)) return { kind: 'empty' };
    if (data !== null && typeof data === 'object' && (data as Json).type === EMPTY_TRUST_PATH) return { kind: 'empty' };
    throw new InvalidDataException('Unsupported trust path type');
}

/** Ramsey/Symfony Uuid::fromString then back to its canonical (lowercase) form. */
function uuidFrom(value: unknown): string {
    const s = String(value ?? '').toLowerCase();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) return s;
    if (/^[0-9a-f]{32}$/.test(s)) return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
    throw new InvalidDataException(`Invalid UUID: "${s}".`);
}

const nullableBool = (v: unknown): boolean | null => (v === null || v === undefined ? null : Boolean(v));

/** CredentialRecordDenormalizer::denormalize: the stored `passkeys.credential` array. */
export function credentialRecordFromArray(data: unknown): CredentialRecord {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new InvalidDataException('Missing publicKeyCredentialId');
    const d = data as Json;
    for (const key of ['publicKeyCredentialId', 'credentialPublicKey', 'userHandle']) {
        if (!(key in d)) throw new InvalidDataException('Missing ' + key);
    }
    return {
        publicKeyCredentialId: b64Decode(d.publicKeyCredentialId),
        type: String(d.type),
        transports: Array.isArray(d.transports) ? d.transports.map(String) : [],
        attestationType: String(d.attestationType),
        trustPath: trustPathFrom(d.trustPath),
        aaguid: uuidFrom(d.aaguid),
        credentialPublicKey: b64Decode(d.credentialPublicKey),
        userHandle: b64Decode(d.userHandle),
        counter: Number(d.counter),
        otherUI: d.otherUI && typeof d.otherUI === 'object' ? (d.otherUI as Json) : null,
        backupEligible: nullableBool(d.backupEligible),
        backupStatus: nullableBool(d.backupStatus),
        uvInitialized: nullableBool(d.uvInitialized),
    };
}

/** CredentialRecordDenormalizer::normalize, i.e. json_decode(WebAuthn::toJson($record), true). */
export function credentialRecordToArray(record: CredentialRecord): Json {
    return withoutNulls({
        publicKeyCredentialId: b64uEncode(record.publicKeyCredentialId),
        type: record.type,
        transports: record.transports,
        attestationType: record.attestationType,
        trustPath: record.trustPath.kind === 'certificate' ? { x5c: record.trustPath.x5c } : [],
        aaguid: record.aaguid,
        credentialPublicKey: b64uEncode(record.credentialPublicKey),
        userHandle: b64uEncode(record.userHandle),
        counter: record.counter,
        otherUI: record.otherUI,
        backupEligible: record.backupEligible,
        backupStatus: record.backupStatus,
        uvInitialized: record.uvInitialized,
    });
}

// ------------------------------------------------------------------ ceremonies

function fail(message: string): never {
    throw new AuthenticatorResponseVerificationException(message);
}

/** parse_url scheme://host[:port] with the default port dropped (CheckAllowedOrigins::buildOrigin). */
function buildOrigin(scheme: string, host: string, port: string | null): string {
    const defaults: Record<string, string> = { https: '443', http: '80' };
    return port === null || port === '' || defaults[scheme] === port ? `${scheme}://${host}` : `${scheme}://${host}:${port}`;
}

function parseOrigin(value: string): { scheme: string | null; host: string | null; port: string | null } {
    const m = /^(?:([a-zA-Z][a-zA-Z0-9+.-]*):)?(?:\/\/([^/?#:]*)(?::(\d+))?)?/.exec(value);
    return { scheme: m?.[1]?.toLowerCase() ?? null, host: m?.[2] ? m[2] : null, port: m?.[3] ?? null };
}

/** CheckAllowedOrigins (allowSubdomains false, no secured RP ids), and CheckTopOrigin with no validator. */
function checkOrigin(clientData: CollectedClientData): void {
    const full: string[] = [];
    const raw: string[] = [];
    for (const allowed of Passkeys.allowedOrigins()) {
        const p = parseOrigin(allowed);
        if (p.scheme && p.host) full.push(buildOrigin(p.scheme, p.host, p.port));
        else if (p.scheme) raw.push(allowed);
        else full.push(buildOrigin('https', p.host ?? allowed, null));
    }
    const origin = clientData.origin;
    if (!raw.includes(origin)) {
        const p = parseOrigin(origin);
        const normalized = p.scheme && p.host ? buildOrigin(p.scheme, p.host, p.port) : null;
        if (normalized === null || !full.includes(normalized)) {
            const host = p.host ?? origin;
            const sub = full.some((f) => {
                const fh = parseOrigin(f).host ?? '';
                return host !== fh && host.endsWith('.' + fh);
            });
            fail(sub ? 'Invalid origin. Subdomains are not allowed.' : 'Invalid origin. Not in the list of allowed origins.');
        }
    }
    if (clientData.topOrigin !== null) {
        if (!clientData.crossOrigin) fail('The response is not cross-origin.');
        fail('A cross-origin response was received but no TopOriginValidator is configured.');
    }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** AuthenticatorAttestationResponseValidator::check (creation ceremony): the new CredentialRecord. */
export async function checkAttestation(response: AuthenticatorAttestationResponse, credential: PublicKeyCredential, options: PublicKeyCredentialCreationOptions, host: string): Promise<CredentialRecord> {
    const authData = response.attestationObject.parsedAuthData;
    if (!authData.credentialID || !authData.aaguid) fail('Not attested credential data');
    if (!authData.credentialPublicKey) fail('Not credential public key available in the attested credential data');
    if (response.clientDataJSON.type !== 'webauthn.create') fail('The client data type is not "webauthn.create".');
    if (!equalBytes(options.challenge, response.clientDataJSON.challenge)) fail('Invalid challenge.');
    checkOrigin(response.clientDataJSON);
    const rpId = options.rp.id ?? host;
    const uvRequired = options.authenticatorSelection?.userVerification === 'required';
    let verified;
    try {
        verified = await verifyRegistrationResponse({
            response: credential.json as never,
            expectedChallenge: b64uEncode(options.challenge),
            expectedOrigin: response.clientDataJSON.origin,
            expectedRPID: rpId,
            requireUserPresence: true,
            requireUserVerification: uvRequired,
            supportedAlgorithmIDs: options.pubKeyCredParams.map((p) => p.alg),
        });
    } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
    }
    if (!verified.verified) fail('Invalid attestation statement.');
    if (authData.credentialID.length > 1023) fail('Credential ID too long.');
    const flags = authData.flags;
    return {
        publicKeyCredentialId: Buffer.from(authData.credentialID),
        type: 'public-key',
        transports: response.transports,
        attestationType: response.attestationObject.fmt,
        trustPath: { kind: 'empty' },
        aaguid: verified.registrationInfo.aaguid.toLowerCase(),
        credentialPublicKey: Buffer.from(authData.credentialPublicKey),
        userHandle: options.user.id,
        counter: authData.counter,
        otherUI: null,
        backupEligible: flags.be,
        backupStatus: flags.bs,
        uvInitialized: flags.uv,
    };
}

/** AuthenticatorAssertionResponseValidator::check (request ceremony): the updated CredentialRecord. */
export async function checkAssertion(record: CredentialRecord, response: AuthenticatorAssertionResponse, credential: PublicKeyCredential, options: PublicKeyCredentialRequestOptions, host: string, userHandle: Buffer | null): Promise<CredentialRecord> {
    // CheckAllowedCredentialList
    if (options.allowCredentials.length > 0 && !options.allowCredentials.some((d) => equalBytes(d.id, record.publicKeyCredentialId))) {
        fail('The credential ID is not allowed.');
    }
    // CheckUserHandle
    const responseHandle = response.userHandle;
    if (userHandle !== null) {
        if (!equalBytes(record.userHandle, userHandle)) fail('Invalid user handle');
        if (responseHandle !== null && responseHandle.length > 0 && !equalBytes(record.userHandle, responseHandle)) fail('Invalid user handle');
    } else if (responseHandle === null || responseHandle.length === 0 || !equalBytes(record.userHandle, responseHandle)) {
        fail('Invalid user handle');
    }
    // CheckClientDataCollectorType, CheckChallenge, CheckAllowedOrigins, CheckTopOrigin
    if (response.clientDataJSON.type !== 'webauthn.get') fail('The client data type is not "webauthn.get".');
    if (!equalBytes(options.challenge, response.clientDataJSON.challenge)) fail('Invalid challenge.');
    checkOrigin(response.clientDataJSON);
    // CheckRelyingPartyIdIdHash, CheckUserWasPresent, CheckUserVerification, CheckBackupBitsAreConsistent,
    // CheckSignature, CheckCounter
    const flags = response.parsedAuthData.flags;
    if (!flags.up) fail('User was not present');
    if (options.userVerification === 'required' && !flags.uv) fail('User authentication required.');
    if (!flags.be && flags.bs) fail('Backup up bit is set but the backup is not eligible.');
    const signCount = response.parsedAuthData.counter;
    if ((signCount !== 0 || record.counter !== 0) && !(signCount > record.counter)) fail('Invalid counter.');
    let verified;
    try {
        verified = await verifyAuthenticationResponse({
            response: credential.json as never,
            expectedChallenge: b64uEncode(options.challenge),
            expectedOrigin: response.clientDataJSON.origin,
            expectedRPID: options.rpId ?? host,
            credential: { id: b64uEncode(record.publicKeyCredentialId), publicKey: new Uint8Array(record.credentialPublicKey), counter: record.counter },
            requireUserVerification: options.userVerification === 'required',
        });
    } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
    }
    if (!verified.verified) fail('Invalid signature.');
    return {
        ...record,
        counter: signCount,
        backupEligible: flags.be,
        backupStatus: flags.bs,
        uvInitialized: record.uvInitialized === false ? flags.uv : record.uvInitialized,
    };
}

// ------------------------------------------------------------------ the facade

export const WebAuthn = {
    /** WebAuthn::toJson for options (the session copy). */
    toJson(options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions): string {
        return JSON.stringify(normalizeOptions(options, false));
    },

    /** WebAuthn::toBrowserArray (null values skipped). */
    toBrowserArray(options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions): Json {
        return normalizeOptions(options, true);
    },

    creationOptionsFromJson(json: string): PublicKeyCredentialCreationOptions {
        return optionsFromJson(json, 'creation') as PublicKeyCredentialCreationOptions;
    },

    requestOptionsFromJson(json: string): PublicKeyCredentialRequestOptions {
        return optionsFromJson(json, 'request') as PublicKeyCredentialRequestOptions;
    },
};
