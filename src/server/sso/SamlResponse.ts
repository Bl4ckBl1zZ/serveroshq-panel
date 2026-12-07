/**
 * App\Sso\SamlResponse (app/Sso/SamlResponse.php) together with the OneLogin\Saml2\Response it
 * extends (php-saml 4.3, vendor/onelogin/php-saml/src/Saml2/Response.php): a SAML Response from
 * the IdP, decrypted with SamlDecrypter when the assertion is encrypted, and isValid() as php-saml
 * runs it (status, one assertion, the signed elements and their references, Conditions and
 * timestamps with 180 seconds of drift, Destination, Audience, Issuers, SubjectConfirmation, then
 * the signatures against the IdP's certificates).
 *
 * The decoded response and the rebuilt decrypted document are kept as strings next to their DOMs:
 * signatures are checked (xml-crypto) on exactly the text the checks here read.
 *
 * Where it differs from php-saml: _queryAssertion() picks the assertion by comparing its ID rather
 * than building an XPath out of it; an EncryptedID in an unencrypted assertion is opened by
 * SamlDecrypter too (AES-GCM and RSA-OAEP only, with every connection key); the decoded response is
 * read as UTF-8.
 */
import { SamlDecrypter } from './SamlDecrypter';
import { SamlSchema } from './SamlSchema';
import {
    ASSERTION_SIGNATURE_XPATH,
    Constants,
    RESPONSE_SIGNATURE_XPATH,
    SamlError,
    SelfUrl,
    type Settings,
    ValidationError,
    base64DecodeLoose,
    elementsByLocalName,
    getStatus,
    htmlentities,
    loadXML,
    parseSAML2Time,
    phpEmpty,
    qualifiedTag,
    query,
    saveXML,
    treeCopyReplace,
    validateSign,
} from './SamlToolkit';
import { SsoException } from './SsoException';
import { time } from '@/server/laravel/clock';

const RESPONSE_TAG = `{${Constants.NS_SAMLP}}Response`;
const ASSERTION_TAG = `{${Constants.NS_SAML}}Assertion`;

export interface NameIdData {
    Value?: string;
    Format?: string;
    SPNameQualifier?: string;
    NameQualifier?: string;
}

export class SamlResponse {
    static phpClass = 'App\\Sso\\SamlResponse';

    /** The decoded response, as received. */
    readonly response: string;

    readonly document: Document;

    /** The response with the assertion decrypted in place, and its text. */
    decryptedDocument: Document | null = null;

    decryptedXml: string | null = null;

    protected encrypted = false;

    protected encryptedNameId = false;

    private error: Error | null = null;

    private validSCDNotOnOrAfter: number | null = null;

    private readonly decryptionKeys: readonly string[];

    /**
     * @throws ValidationError when it isn't XML, Error for a DOCTYPE, SsoException when an
     *   encrypted assertion can't be opened.
     */
    constructor(
        private readonly settings: Settings,
        response: string,
        decryptionKeys: readonly string[],
    ) {
        this.decryptionKeys = decryptionKeys;
        this.response = base64DecodeLoose(response).toString('utf8');

        const document = loadXML(this.response);
        if (document === false) {
            throw new ValidationError('SAML Response could not be processed', ValidationError.INVALID_XML_FORMAT);
        }
        this.document = document;

        if (elementsByLocalName(this.document, 'EncryptedAssertion').length !== 0) {
            this.encrypted = true;
            this.decryptedDocument = this.decryptAssertion(loadXML(this.response) as Document);
        }
    }

    wasEncrypted(): boolean {
        return this.encrypted;
    }

    /** php-saml's Response::isValid($requestId). The reason it isn't is in getError(). */
    isValid(requestId: string | null = null): boolean {
        this.error = null;
        try {
            const root = this.document.documentElement;
            if (root.getAttribute('Version') !== '2.0') {
                throw new ValidationError('Unsupported SAML version', ValidationError.UNSUPPORTED_SAML_VERSION);
            }

            if (!root.hasAttribute('ID')) {
                throw new ValidationError('Missing ID attribute on SAML Response', ValidationError.MISSING_ID);
            }

            this.checkStatus();

            if (!this.validateNumAssertions()) {
                throw new ValidationError('SAML Response must contain 1 assertion', ValidationError.WRONG_NUMBER_OF_ASSERTIONS);
            }

            const idPEntityId = this.settings.getIdPData().entityId;
            const spEntityId = this.settings.getSPData().entityId;

            const signedElements = this.processSignedElements();
            const hasSignedResponse = signedElements.includes(RESPONSE_TAG);
            const hasSignedAssertion = signedElements.includes(ASSERTION_TAG);

            if (this.settings.isStrict()) {
                const security = this.settings.getSecurityData();

                if (security.wantXMLValidation) {
                    const message = 'Invalid SAML Response. Not match the saml-schema-protocol-2.0.xsd';
                    if (!SamlSchema.validate(this.document)) {
                        throw new ValidationError(message, ValidationError.INVALID_XML_FORMAT);
                    }
                    if (this.encrypted && !SamlSchema.validate(this.decryptedDocument as Document)) {
                        throw new ValidationError(message, ValidationError.INVALID_XML_FORMAT);
                    }
                }

                const currentURL = SelfUrl.routedNoQuery();

                const responseInResponseTo = root.hasAttribute('InResponseTo') ? root.getAttribute('InResponseTo') : null;

                if (requestId === null && responseInResponseTo !== null && security.rejectUnsolicitedResponsesWithInResponseTo) {
                    throw new ValidationError(
                        'The Response has an InResponseTo attribute: ' + responseInResponseTo + ' while no InResponseTo was expected',
                        ValidationError.WRONG_INRESPONSETO,
                    );
                }

                if (requestId !== null && requestId !== responseInResponseTo) {
                    if (responseInResponseTo === null) {
                        throw new ValidationError(
                            `No InResponseTo at the Response, but it was provided the requestId related to the AuthNRequest sent by the SP: ${requestId}`,
                            ValidationError.WRONG_INRESPONSETO,
                        );
                    }
                    throw new ValidationError(
                        `The InResponseTo of the Response: ${responseInResponseTo}, does not match the ID of the AuthNRequest sent by the SP: ${requestId}`,
                        ValidationError.WRONG_INRESPONSETO,
                    );
                }

                if (!this.encrypted && security.wantAssertionsEncrypted) {
                    throw new ValidationError('The assertion of the Response is not encrypted and the SP requires it', ValidationError.NO_ENCRYPTED_ASSERTION);
                }

                this.encryptedNameId = this.encryptedNameId || this.queryAssertion('/saml:Subject/saml:EncryptedID/xenc:EncryptedData').length > 0;
                if (!this.encryptedNameId && security.wantNameIdEncrypted) {
                    throw new ValidationError('The NameID of the Response is not encrypted and the SP requires it', ValidationError.NO_ENCRYPTED_NAMEID);
                }

                if (!this.checkOneCondition()) {
                    throw new ValidationError('The Assertion must include a Conditions element', ValidationError.MISSING_CONDITIONS);
                }

                this.validateTimestamps();

                if (!this.checkOneAuthnStatement()) {
                    throw new ValidationError('The Assertion must include an AuthnStatement element', ValidationError.WRONG_NUMBER_OF_AUTHSTATEMENTS);
                }

                if (this.queryAssertion('/saml:AttributeStatement/saml:EncryptedAttribute').length > 0) {
                    throw new ValidationError('There is an EncryptedAttribute in the Response and this SP not support them', ValidationError.ENCRYPTED_ATTRIBUTES);
                }

                if (root.hasAttribute('Destination')) {
                    const destination = (root.getAttribute('Destination') ?? '').trim();
                    if (phpEmpty(destination)) {
                        if (!security.relaxDestinationValidation) {
                            throw new ValidationError('The response has an empty Destination value', ValidationError.EMPTY_DESTINATION);
                        }
                    } else if (!SamlResponse.startsWith(destination, currentURL, security.destinationStrictlyMatches)) {
                        // getSelfURLNoQuery() is the same URL here: SamlClient::atUrl pins both.
                        throw new ValidationError(`The response was received at ${currentURL} instead of ${destination}`, ValidationError.WRONG_DESTINATION);
                    }
                }

                const validAudiences = this.getAudiences();
                if (validAudiences.length > 0 && !validAudiences.includes(spEntityId)) {
                    throw new ValidationError(
                        "Invalid audience for this Response (expected '" + spEntityId + "', got '" + validAudiences.join(',') + "')",
                        ValidationError.WRONG_AUDIENCE,
                    );
                }

                for (const issuer of this.getIssuers()) {
                    const trimmedIssuer = issuer.trim();
                    if (phpEmpty(trimmedIssuer) || trimmedIssuer !== idPEntityId) {
                        throw new ValidationError(
                            "Invalid issuer in the Assertion/Response (expected '" + idPEntityId + "', got '" + trimmedIssuer + "')",
                            ValidationError.WRONG_ISSUER,
                        );
                    }
                }

                const sessionExpiration = this.getSessionNotOnOrAfter();
                if (!phpEmpty(sessionExpiration) && (sessionExpiration as number) + Constants.ALLOWED_CLOCK_DRIFT <= time()) {
                    throw new ValidationError(
                        'The attributes have expired, based on the SessionNotOnOrAfter of the AttributeStatement of this Response',
                        ValidationError.SESSION_EXPIRED,
                    );
                }

                let anySubjectConfirmation = false;
                for (const scn of this.queryAssertion('/saml:Subject/saml:SubjectConfirmation')) {
                    if (scn.hasAttribute('Method') && scn.getAttribute('Method') !== Constants.CM_BEARER) {
                        continue;
                    }
                    const scnData = elementsByLocalName(scn, 'SubjectConfirmationData')[0];
                    if (scnData === undefined) {
                        continue;
                    }
                    if (scnData.hasAttribute('InResponseTo')) {
                        const inResponseTo = scnData.getAttribute('InResponseTo');
                        if (responseInResponseTo !== null && responseInResponseTo !== inResponseTo) {
                            continue;
                        }
                    }
                    if (scnData.hasAttribute('Recipient')) {
                        const recipient = scnData.getAttribute('Recipient') ?? '';
                        if (!phpEmpty(recipient) && !recipient.includes(currentURL)) {
                            continue;
                        }
                    }
                    let noa: number | null = null;
                    if (scnData.hasAttribute('NotOnOrAfter')) {
                        noa = parseSAML2Time(scnData.getAttribute('NotOnOrAfter'));
                        if ((noa ?? 0) + Constants.ALLOWED_CLOCK_DRIFT <= time()) {
                            continue;
                        }
                    }
                    if (scnData.hasAttribute('NotBefore')) {
                        const nb = parseSAML2Time(scnData.getAttribute('NotBefore'));
                        if (nb !== null && nb > time() + Constants.ALLOWED_CLOCK_DRIFT) {
                            continue;
                        }
                    }

                    if (scnData.hasAttribute('NotOnOrAfter')) {
                        this.validSCDNotOnOrAfter = noa;
                    }
                    anySubjectConfirmation = true;
                    break;
                }

                if (!anySubjectConfirmation) {
                    throw new ValidationError('A valid SubjectConfirmation was not found on this Response', ValidationError.WRONG_SUBJECTCONFIRMATION);
                }

                if (security.wantAssertionsSigned && !hasSignedAssertion) {
                    throw new ValidationError('The Assertion of the Response is not signed and the SP requires it', ValidationError.NO_SIGNED_ASSERTION);
                }

                if (security.wantMessagesSigned && !hasSignedResponse) {
                    throw new ValidationError('The Message of the Response is not signed and the SP requires it', ValidationError.NO_SIGNED_MESSAGE);
                }
            }

            if (signedElements.length === 0 || (!hasSignedResponse && !hasSignedAssertion)) {
                throw new ValidationError('No Signature found. SAML Response rejected', ValidationError.NO_SIGNATURE_FOUND);
            }

            const certificates = this.settings.getIdPData().x509certMulti.signing;
            if (hasSignedResponse && !validateSign(this.response, RESPONSE_SIGNATURE_XPATH, certificates)) {
                throw new ValidationError('Signature validation failed. SAML Response rejected', ValidationError.INVALID_SIGNATURE);
            }

            const assertionXml = this.encrypted ? (this.decryptedXml as string) : this.response;
            if (hasSignedAssertion && !validateSign(assertionXml, ASSERTION_SIGNATURE_XPATH, certificates)) {
                throw new ValidationError('Signature validation failed. SAML Response rejected', ValidationError.INVALID_SIGNATURE);
            }

            return true;
        } catch (e) {
            this.error = e instanceof Error ? e : new Error(String(e));
            return false;
        }
    }

    /** strncmp($destination, $currentURL, strlen($destination)) === 0 (or the URL's length, when not strict), on bytes. */
    private static startsWith(destination: string, currentURL: string, strictly: boolean): boolean {
        const expected = Buffer.from(destination, 'utf8');
        const actual = Buffer.from(currentURL, 'utf8');
        const length = strictly ? expected.length : actual.length;
        const a = expected.subarray(0, length);
        const b = actual.subarray(0, length);
        return a.length === b.length ? a.equals(b) : false;
    }

    getId(): string | null {
        const root = this.document.documentElement;
        return root.hasAttribute('ID') ? root.getAttribute('ID') : null;
    }

    getAssertionId(): string | null {
        if (!this.validateNumAssertions()) {
            throw new ValidationError('SAML Response must contain 1 Assertion.', ValidationError.WRONG_NUMBER_OF_ASSERTIONS);
        }
        const assertions = this.queryAssertion('');
        return assertions.length === 1 && assertions[0].hasAttribute('ID') ? assertions[0].getAttribute('ID') : null;
    }

    getAssertionNotOnOrAfter(): number | null {
        return this.validSCDNotOnOrAfter;
    }

    checkStatus(): void {
        const status = getStatus(this.document);
        if (status.code !== Constants.STATUS_SUCCESS) {
            const printableCode = status.code.split(':').pop() ?? '';
            let message = 'The status code of the Response was not Success, was ' + printableCode;
            if (!phpEmpty(status.msg)) {
                message += ' -> ' + status.msg;
            }
            throw new ValidationError(message, ValidationError.STATUS_CODE_IS_NOT_SUCCESS);
        }
    }

    checkOneCondition(): boolean {
        return this.queryAssertion('/saml:Conditions').length === 1;
    }

    checkOneAuthnStatement(): boolean {
        return this.queryAssertion('/saml:AuthnStatement').length === 1;
    }

    getAudiences(): string[] {
        const audiences: string[] = [];
        for (const entry of this.queryAssertion('/saml:Conditions/saml:AudienceRestriction/saml:Audience')) {
            const value = (entry.textContent ?? '').trim();
            if (!phpEmpty(value) && !audiences.includes(value)) {
                audiences.push(value);
            }
        }
        return audiences;
    }

    getIssuers(): string[] {
        const issuers: string[] = [];

        const responseIssuer = query(this.document, '/samlp:Response/saml:Issuer');
        if (responseIssuer.length > 0) {
            if (responseIssuer.length !== 1) {
                throw new ValidationError('Issuer of the Response is multiple.', ValidationError.ISSUER_MULTIPLE_IN_RESPONSE);
            }
            issuers.push(responseIssuer[0].textContent ?? '');
        }

        const assertionIssuer = this.queryAssertion('/saml:Issuer');
        if (assertionIssuer.length !== 1) {
            throw new ValidationError('Issuer of the Assertion not found or multiple.', ValidationError.ISSUER_NOT_FOUND_IN_ASSERTION);
        }
        issuers.push(assertionIssuer[0].textContent ?? '');

        return [...new Set(issuers)];
    }

    getNameIdData(): NameIdData {
        const encryptedIdData = this.queryAssertion('/saml:Subject/saml:EncryptedID/xenc:EncryptedData');

        let nameId: Element | null = null;
        if (encryptedIdData.length === 1) {
            if (this.decryptionKeys.length === 0) {
                throw new SamlError('No private key available, check settings', SamlError.PRIVATE_KEY_NOT_FOUND);
            }
            nameId = SamlDecrypter.decrypt(encryptedIdData[0], this.decryptionKeys);
        } else {
            const entries = this.queryAssertion('/saml:Subject/saml:NameID');
            if (entries.length === 1) {
                nameId = entries[0];
            }
        }

        const data: NameIdData = {};
        const security = this.settings.getSecurityData();
        if (nameId === null) {
            if (security.wantNameId) {
                throw new ValidationError('NameID not found in the assertion of the Response', ValidationError.NO_NAMEID);
            }
            return data;
        }

        const value = nameId.textContent ?? '';
        if (this.settings.isStrict() && security.wantNameId && phpEmpty(value)) {
            throw new ValidationError('An empty NameID value found', ValidationError.EMPTY_NAMEID);
        }
        data.Value = value;

        for (const attr of ['Format', 'SPNameQualifier', 'NameQualifier'] as const) {
            if (nameId.hasAttribute(attr)) {
                const attrValue = nameId.getAttribute(attr) ?? '';
                if (this.settings.isStrict() && attr === 'SPNameQualifier' && this.settings.getSPData().entityId !== attrValue) {
                    throw new ValidationError('The SPNameQualifier value mismatch the SP entityID value.', ValidationError.SP_NAME_QUALIFIER_NAME_MISMATCH);
                }
                data[attr] = attrValue;
            }
        }

        return data;
    }

    getNameId(): string | null {
        return this.getNameIdData().Value ?? null;
    }

    getNameIdFormat(): string | null {
        return this.getNameIdData().Format ?? null;
    }

    getNameIdNameQualifier(): string | null {
        return this.getNameIdData().NameQualifier ?? null;
    }

    getNameIdSPNameQualifier(): string | null {
        return this.getNameIdData().SPNameQualifier ?? null;
    }

    getSessionNotOnOrAfter(): number | null {
        const entries = this.queryAssertion('/saml:AuthnStatement[@SessionNotOnOrAfter]');
        return entries.length !== 0 ? parseSAML2Time(entries[0].getAttribute('SessionNotOnOrAfter')) : null;
    }

    getSessionIndex(): string | null {
        const entries = this.queryAssertion('/saml:AuthnStatement[@SessionIndex]');
        return entries.length !== 0 ? entries[0].getAttribute('SessionIndex') : null;
    }

    getAttributes(): Record<string, string[]> {
        return this.getAttributesByKeyName('Name');
    }

    getAttributesWithFriendlyName(): Record<string, string[]> {
        return this.getAttributesByKeyName('FriendlyName');
    }

    private getAttributesByKeyName(keyName: 'Name' | 'FriendlyName'): Record<string, string[]> {
        const attributes: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
        const allowRepeatAttributeName = this.settings.getSecurityData().allowRepeatAttributeName;
        for (const entry of this.queryAssertion('/saml:AttributeStatement/saml:Attribute')) {
            // xmldom gives undefined, not null, for a missing attribute.
            const keyNode = entry.getAttributeNode(keyName) ?? null;
            if (keyNode === null) {
                continue;
            }
            const name = keyNode.value;
            const repeated = Object.hasOwn(attributes, name);
            if (repeated && !allowRepeatAttributeName) {
                throw new ValidationError('Found an Attribute element with duplicated ' + keyName, ValidationError.DUPLICATED_ATTRIBUTE_NAME_FOUND);
            }
            const values: string[] = [];
            for (let child = entry.firstChild; child !== null; child = child.nextSibling) {
                if (child.nodeType === 1 && (child as Element).localName === 'AttributeValue') {
                    values.push(child.textContent ?? '');
                }
            }
            attributes[name] = repeated ? [...attributes[name], ...values] : values;
        }
        return attributes;
    }

    validateNumAssertions(): boolean {
        const encryptedAssertions = elementsByLocalName(this.document, 'EncryptedAssertion').length;
        const assertions = elementsByLocalName(this.document, 'Assertion').length;
        let valid = assertions + encryptedAssertions === 1;
        if (this.encrypted) {
            valid = valid && elementsByLocalName(this.decryptedDocument as Document, 'Assertion').length === 1;
        }
        return valid;
    }

    processSignedElements(): string[] {
        const signedElements: string[] = [];
        const verifiedSeis: string[] = [];
        const verifiedIds: string[] = [];

        const document = this.encrypted ? (this.decryptedDocument as Document) : this.document;
        for (const signNode of elementsByLocalName(document, 'Signature')) {
            const parent = signNode.parentNode;
            const signedElement = qualifiedTag(parent);
            if (signedElement !== RESPONSE_TAG && signedElement !== ASSERTION_TAG) {
                throw new ValidationError(`Invalid Signature Element ${signedElement} SAML Response rejected`, ValidationError.WRONG_SIGNED_ELEMENT);
            }

            const idValue = (parent as Element).getAttribute('ID') ?? '';
            if (phpEmpty(idValue)) {
                throw new ValidationError('Signed Element must contain an ID. SAML Response rejected', ValidationError.ID_NOT_FOUND_IN_SIGNED_ELEMENT);
            }
            if (verifiedIds.includes(idValue)) {
                throw new ValidationError('Duplicated ID. SAML Response rejected', ValidationError.DUPLICATED_ID_IN_SIGNED_ELEMENTS);
            }
            verifiedIds.push(idValue);

            const references = elementsByLocalName(signNode, 'Reference');
            if (references.length !== 1) {
                throw new ValidationError('Unexpected number of Reference nodes found for signature. SAML Response rejected.', ValidationError.UNEXPECTED_REFERENCE);
            }
            const uri = references[0].getAttribute('URI') ?? '';
            if (!phpEmpty(uri)) {
                const sei = uri.slice(1);
                if (sei !== idValue) {
                    throw new ValidationError('Found an invalid Signed Element. SAML Response rejected', ValidationError.INVALID_SIGNED_ELEMENT);
                }
                if (verifiedSeis.includes(sei)) {
                    throw new ValidationError('Duplicated Reference URI. SAML Response rejected', ValidationError.DUPLICATED_REFERENCE_IN_SIGNED_ELEMENTS);
                }
                verifiedSeis.push(sei);
            }
            signedElements.push(signedElement);
        }

        if (signedElements.length > 0 && !this.validateSignedElements(signedElements)) {
            throw new ValidationError('Found an unexpected Signature Element. SAML Response rejected', ValidationError.UNEXPECTED_SIGNED_ELEMENTS);
        }
        return signedElements;
    }

    validateTimestamps(): boolean {
        const document = this.encrypted ? (this.decryptedDocument as Document) : this.document;
        for (const conditions of elementsByLocalName(document, 'Conditions')) {
            const nb = conditions.getAttributeNode('NotBefore') ?? null;
            const na = conditions.getAttributeNode('NotOnOrAfter') ?? null;
            const notBefore = nb !== null ? parseSAML2Time(nb.value) : null;
            if (nb !== null && notBefore !== null && notBefore > time() + Constants.ALLOWED_CLOCK_DRIFT) {
                throw new ValidationError('Could not validate timestamp: not yet valid. Check system clock.', ValidationError.ASSERTION_TOO_EARLY);
            }
            const notOnOrAfter = na !== null ? parseSAML2Time(na.value) : null;
            if (na !== null && (notOnOrAfter ?? 0) + Constants.ALLOWED_CLOCK_DRIFT <= time()) {
                throw new ValidationError('Could not validate timestamp: expired. Check system clock.', ValidationError.ASSERTION_EXPIRED);
            }
        }
        return true;
    }

    validateSignedElements(signedElements: string[]): boolean {
        if (signedElements.length > 2) {
            return false;
        }
        const count = (tag: string): number => signedElements.filter((element) => element === tag).length;
        if (count(RESPONSE_TAG) > 1 || count(ASSERTION_TAG) > 1 || (count(RESPONSE_TAG) === 0 && count(ASSERTION_TAG) === 0)) {
            return false;
        }

        if (count(RESPONSE_TAG) > 0 && query(this.document, RESPONSE_SIGNATURE_XPATH).length !== 1) {
            throw new ValidationError('Unexpected number of Response signatures found. SAML Response rejected.', ValidationError.WRONG_NUMBER_OF_SIGNATURES_IN_RESPONSE);
        }

        if (count(ASSERTION_TAG) > 0 && query(this.encrypted ? (this.decryptedDocument as Document) : this.document, ASSERTION_SIGNATURE_XPATH).length !== 1) {
            throw new ValidationError('Unexpected number of Assertion signatures found. SAML Response rejected.', ValidationError.WRONG_NUMBER_OF_SIGNATURES_IN_ASSERTION);
        }

        return true;
    }

    /**
     * Response::_queryAssertion: the path under the assertion the signature covers (the one whose
     * ID the assertion's, or else the response's, Reference names).
     */
    protected queryAssertion(path: string): Element[] {
        const document = this.encrypted ? (this.decryptedDocument as Document) : this.document;
        const byId = (elements: Element[], id: string): Element[] => elements.filter((element) => element.hasAttribute('ID') && element.getAttribute('ID') === id);

        let assertions: Element[];
        const assertionReference = query(document, '/samlp:Response/saml:Assertion/ds:Signature/ds:SignedInfo/ds:Reference')[0];
        if (assertionReference === undefined) {
            const responseReference = query(document, '/samlp:Response/ds:Signature/ds:SignedInfo/ds:Reference')[0];
            if (responseReference !== undefined) {
                assertions = byId(query(document, '/samlp:Response'), SamlResponse.referencedId(responseReference)).flatMap((response) => query(response, './saml:Assertion'));
            } else {
                assertions = query(document, '/samlp:Response/saml:Assertion');
            }
        } else {
            assertions = byId(query(document, '/samlp:Response/saml:Assertion'), SamlResponse.referencedId(assertionReference));
        }

        return path === '' ? assertions : assertions.flatMap((assertion) => query(assertion, '.' + path));
    }

    /** The ID a Reference names: its URI without the "#", or (empty URI) its Signature's parent's. */
    private static referencedId(reference: Element): string {
        const uri = reference.getAttribute('URI') ?? '';
        if (phpEmpty(uri)) {
            const signed = reference.parentNode?.parentNode?.parentNode;
            return signed !== null && signed !== undefined && signed.nodeType === 1 ? ((signed as Element).getAttribute('ID') ?? '') : '';
        }
        return uri.slice(1);
    }

    getErrorException(): Error | null {
        return this.error;
    }

    getError(escape = true): string | null {
        if (this.error === null) {
            return null;
        }
        return escape ? htmlentities(this.error.message) : this.error.message;
    }

    getXMLDocument(): Document {
        return this.encrypted ? (this.decryptedDocument as Document) : this.document;
    }

    /** @throws SsoException */
    protected decryptAssertion(dom: Document): Document {
        if (this.decryptionKeys.length === 0) {
            throw new SsoException('Your identity provider encrypted the sign-in, but this connection has no encryption key yet. Open it in Settings and save it once.');
        }
        try {
            return this.open(dom);
        } catch (e) {
            if (e instanceof SsoException) throw e;
            throw SamlDecrypter.failed();
        }
    }

    private open(dom: Document): Document {
        const encryptedData = query(dom, '//saml:EncryptedAssertion/xenc:EncryptedData')[0];
        if (encryptedData === undefined || encryptedData.parentNode === null || encryptedData.parentNode.nodeType !== 1) {
            throw SamlDecrypter.failed();
        }

        const decrypted = SamlDecrypter.decrypt(encryptedData, this.decryptionKeys);
        if ((decrypted.namespaceURI ?? null) !== Constants.NS_SAML || decrypted.localName !== 'Assertion') {
            throw SamlDecrypter.failed();
        }

        const encryptedId = query(decrypted, './saml:Subject/saml:EncryptedID/xenc:EncryptedData')[0];
        if (encryptedId !== undefined && encryptedId.parentNode !== null && encryptedId.parentNode.nodeType === 1) {
            this.encryptedNameId = true;
            const nameId = SamlDecrypter.decrypt(encryptedId, this.decryptionKeys);
            treeCopyReplace(encryptedId.parentNode, nameId);
        }

        const encryptedAssertion = encryptedData.parentNode;
        if (!decrypted.hasAttributeNS(Constants.NS_XMLNS, 'saml')) {
            decrypted.setAttributeNS(Constants.NS_XMLNS, 'xmlns:saml', Constants.NS_SAML);
        }
        treeCopyReplace(encryptedAssertion, decrypted);

        const xml = saveXML(dom);
        const rebuilt = loadXML(xml);
        if (rebuilt === false) {
            throw SamlDecrypter.failed();
        }
        this.decryptedXml = xml;

        return rebuilt;
    }
}
