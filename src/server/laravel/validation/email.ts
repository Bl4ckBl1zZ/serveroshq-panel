/**
 * Laravel's `email` validation rule (ValidatesAttributes::validateEmail).
 *
 *   validateEmailValue('user@example.com', [])          // RFCValidation
 *   validateEmailValue('user@example.com', ['strict'])  // NoRFCWarningsValidation
 *   validateEmailValue('user@example.com', ['filter'])  // FILTER_VALIDATE_EMAIL
 *
 * A line-by-line port of egulias/email-validator v4 (EmailLexer, EmailParser,
 * Parser/*, RFCValidation, NoRFCWarningsValidation, MultipleValidationWithAnd)
 * and of php-src's FILTER_VALIDATE_EMAIL pattern (ext/filter/logical_filters.c),
 * checked against tests/fixtures/validation/email.json.
 *
 * Known gaps (see port/stubs/validation.md):
 *   - `dns` and `spoof` need DNS lookups / ICU spoof checks and throw here;
 *   - PHP's FILTER_VALIDATE_EMAIL fails when its regex hits pcre.backtrack_limit
 *     (from about 6 quoted segments in one local part); this port gives the
 *     pattern's real answer instead;
 *   - non-ASCII label length uses an approximation of ICU's UTS #46 mapping.
 */

// Token types (EmailLexer constants).
const S_EMPTY = -1;
const C_NUL = 0;
const S_HTAB = 9;
const S_LF = 10;
const S_CR = 13;
const S_SP = 32;
const EXCLAMATION = 33;
const S_DQUOTE = 34;
const NUMBER_SIGN = 35;
const DOLLAR = 36;
const PERCENTAGE = 37;
const AMPERSAND = 38;
const S_SQUOTE = 39;
const S_OPENPARENTHESIS = 40;
const S_CLOSEPARENTHESIS = 41;
const ASTERISK = 42;
const S_PLUS = 43;
const S_COMMA = 44;
const S_HYPHEN = 45;
const S_DOT = 46;
const S_SLASH = 47;
const S_COLON = 58;
const S_SEMICOLON = 59;
const S_LOWERTHAN = 60;
const S_EQUAL = 61;
const S_GREATERTHAN = 62;
const QUESTIONMARK = 63;
const S_AT = 64;
const S_OPENBRACKET = 91;
const S_BACKSLASH = 92;
const S_CLOSEBRACKET = 93;
const CARET = 94;
const S_UNDERSCORE = 95;
const S_BACKTICK = 96;
const S_OPENCURLYBRACES = 123;
const S_PIPE = 124;
const S_CLOSECURLYBRACES = 125;
const S_TILDE = 126;
const C_DEL = 127;
const INVERT_QUESTIONMARK = 168;
const INVERT_EXCLAMATION = 173;
const GENERIC = 300;
const S_IPV6TAG = 301;
const INVALID = 302;
const CRLF = 1310;
const S_DOUBLECOLON = 5858;

const CHAR_VALUE = new Map<string, number>([
    ['{', S_OPENCURLYBRACES],
    ['}', S_CLOSECURLYBRACES],
    ['(', S_OPENPARENTHESIS],
    [')', S_CLOSEPARENTHESIS],
    ['<', S_LOWERTHAN],
    ['>', S_GREATERTHAN],
    ['[', S_OPENBRACKET],
    [']', S_CLOSEBRACKET],
    [':', S_COLON],
    [';', S_SEMICOLON],
    ['@', S_AT],
    ['\\', S_BACKSLASH],
    ['/', S_SLASH],
    [',', S_COMMA],
    ['.', S_DOT],
    ["'", S_SQUOTE],
    ['`', S_BACKTICK],
    ['"', S_DQUOTE],
    ['-', S_HYPHEN],
    ['::', S_DOUBLECOLON],
    [' ', S_SP],
    ['\t', S_HTAB],
    ['\r', S_CR],
    ['\n', S_LF],
    ['\r\n', CRLF],
    ['IPv6', S_IPV6TAG],
    ['', S_EMPTY],
    ['\\0', C_NUL], // PHP '\0' in single quotes: a backslash and a zero, never a token
    ['*', ASTERISK],
    ['!', EXCLAMATION],
    ['&', AMPERSAND],
    ['^', CARET],
    ['$', DOLLAR],
    ['%', PERCENTAGE],
    ['~', S_TILDE],
    ['|', S_PIPE],
    ['_', S_UNDERSCORE],
    ['=', S_EQUAL],
    ['+', S_PLUS],
    ['¿', INVERT_QUESTIONMARK],
    ['?', QUESTIONMARK],
    ['#', NUMBER_SIGN],
    ['¡', INVERT_EXCLAMATION],
]);

// The doctrine/lexer split regex: (catchable)|(...)|non-catchable, flags iu.
const SCAN_REGEX = /([a-zA-Z]+[46]?)|([^\x00-\x7F])|([0-9]+)|(\r\n)|(::)|(\s+?)|(.)|[\xA0-\xff]+/giu;
const SCAN_GROUPS = 7;
// INVALID_CHARS_REGEX: a token made only of symbols and "other" (control, format, unassigned...).
const VALID_CHAR_REGEX = /[^\p{S}\p{C}]/u;

interface Token {
    readonly value: string;
    readonly type: number;
}

/** The lexer's null token; compared by identity like PHP's `$this->nullToken`. */
const NULL_TOKEN: Token = Object.freeze({ value: '', type: S_EMPTY });

type Result = { readonly valid: true } | { readonly valid: false; readonly reason: string };

const VALID: Result = Object.freeze({ valid: true });

function invalid(reason: string): Result {
    return { valid: false, reason };
}

function byteLength(value: string): number {
    return Buffer.byteLength(value, 'utf8');
}

/** EmailLexer on top of Doctrine's AbstractLexer. */
class EmailLexer {
    private tokens: Token[] = [];
    private position = 0;
    private token: Token | null = null;
    private invalidTokens = false;
    private accumulator = '';
    private recording = false;

    lookahead: Token | null = null;
    previous: Token = NULL_TOKEN;
    current: Token = NULL_TOKEN;

    setInput(input: string): void {
        this.tokens = [];
        this.reset();
        this.scan(input);
    }

    reset(): void {
        this.invalidTokens = false;
        this.lookahead = null;
        this.token = null;
        this.position = 0;
        this.current = this.previous = NULL_TOKEN;
    }

    clone(): EmailLexer {
        const copy = new EmailLexer();
        copy.tokens = this.tokens;
        copy.position = this.position;
        copy.token = this.token;
        copy.invalidTokens = this.invalidTokens;
        copy.accumulator = this.accumulator;
        copy.recording = this.recording;
        copy.lookahead = this.lookahead;
        copy.previous = this.previous;
        copy.current = this.current;

        return copy;
    }

    moveNext(): boolean {
        if (this.recording && this.previous === NULL_TOKEN) {
            this.accumulator += this.current.value;
        }
        this.previous = this.current;
        if (this.lookahead === null) {
            this.lookahead = NULL_TOKEN;
        }

        this.token = this.lookahead;
        this.lookahead = this.position < this.tokens.length ? this.tokens[this.position++] : null;
        const hasNext = this.lookahead !== null;

        this.current = this.token ?? NULL_TOKEN;
        if (this.recording) {
            this.accumulator += this.current.value;
        }

        return hasNext;
    }

    isNextToken(type: number): boolean {
        return this.lookahead !== null && this.lookahead.type === type;
    }

    isNextTokenAny(types: readonly number[]): boolean {
        return this.lookahead !== null && types.includes(this.lookahead.type);
    }

    /** EmailLexer::find(): whether a token of the type is at or after the lookahead (PHP throws when not). */
    find(type: number): boolean {
        const search = this.clone();
        while (search.lookahead !== null && search.lookahead.type !== type) {
            search.moveNext();
        }

        return search.lookahead !== null;
    }

    hasInvalidTokens(): boolean {
        return this.invalidTokens;
    }

    getAccumulatedValues(): string {
        return this.accumulator;
    }

    startRecording(): void {
        this.recording = true;
    }

    stopRecording(): void {
        this.recording = false;
    }

    clearRecorded(): void {
        this.accumulator = '';
    }

    /** preg_split(regex, input, -1, NO_EMPTY | DELIM_CAPTURE | OFFSET_CAPTURE). */
    private scan(input: string): void {
        let last = 0;
        for (const match of input.matchAll(SCAN_REGEX)) {
            if (match.index > last) {
                this.push(input.slice(last, match.index));
            }
            for (let group = 1; group <= SCAN_GROUPS; group++) {
                const captured = match[group];
                if (captured !== undefined && captured !== '') {
                    this.push(captured);
                }
            }
            last = match.index + match[0].length;
        }
        if (last < input.length) {
            this.push(input.slice(last));
        }
    }

    private push(value: string): void {
        this.tokens.push({ value, type: this.getType(value) });
    }

    private getType(value: string): number {
        const known = CHAR_VALUE.get(value);
        if (known !== undefined) {
            return known;
        }
        if (value === '\0') {
            return C_NUL;
        }
        if (!VALID_CHAR_REGEX.test(value)) {
            this.invalidTokens = true;

            return INVALID;
        }

        return GENERIC;
    }
}

/** Parser\PartParser. */
abstract class PartParser {
    warnings: string[] = [];

    constructor(protected readonly lexer: EmailLexer) {}

    abstract parse(): Result;

    protected parseFWS(): Result {
        const foldingWS = new FoldingWhiteSpace(this.lexer);
        const result = foldingWS.parse();
        this.warnings.push(...foldingWS.warnings);

        return result;
    }

    protected checkConsecutiveDots(): Result {
        if (this.lexer.current.type === S_DOT && this.lexer.isNextToken(S_DOT)) {
            return invalid('ConsecutiveDot');
        }

        return VALID;
    }

    protected escaped(): boolean {
        return this.lexer.previous.type === S_BACKSLASH && this.lexer.current.type !== GENERIC;
    }
}

/** Parser\FoldingWhiteSpace. */
class FoldingWhiteSpace extends PartParser {
    private static readonly FWS_TYPES = [S_SP, S_HTAB, S_CR, S_LF, CRLF];

    parse(): Result {
        if (!this.isFWS()) {
            return VALID;
        }
        const previous = this.lexer.previous;

        const crlf = this.checkCRLFInFWS();
        if (!crlf.valid) {
            return crlf;
        }
        if (this.lexer.current.type === S_CR) {
            return invalid('CRNoLF');
        }
        if (this.lexer.isNextToken(GENERIC) && previous.type !== S_AT) {
            return invalid('AtextAfterCFWS');
        }
        if (this.lexer.current.type === S_LF || this.lexer.current.type === C_NUL) {
            return invalid('ExpectingCTEXT');
        }
        if (this.lexer.isNextToken(S_AT) || previous.type === S_AT) {
            this.warnings.push('CFWSNearAt');
        } else {
            this.warnings.push('CFWSWithFWS');
        }

        return VALID;
    }

    private checkCRLFInFWS(): Result {
        if (this.lexer.current.type !== CRLF) {
            return VALID;
        }
        if (!this.lexer.isNextTokenAny([S_SP, S_HTAB])) {
            return invalid('CRLFX2');
        }

        return VALID;
    }

    private isFWS(): boolean {
        if (this.escaped()) {
            return false;
        }

        return FoldingWhiteSpace.FWS_TYPES.includes(this.lexer.current.type);
    }
}

interface CommentStrategy {
    exitCondition(lexer: EmailLexer, openedParenthesis: number): boolean;
    endOfLoopValidations(lexer: EmailLexer): Result;
    readonly warnings: string[];
}

/** Parser\CommentStrategy\LocalComment. */
class LocalComment implements CommentStrategy {
    readonly warnings: string[] = [];

    exitCondition(lexer: EmailLexer): boolean {
        return !lexer.isNextToken(S_AT);
    }

    endOfLoopValidations(lexer: EmailLexer): Result {
        if (!lexer.isNextToken(S_AT)) {
            return invalid('ExpectingATEXT');
        }
        this.warnings.push('CFWSNearAt');

        return VALID;
    }
}

/** Parser\CommentStrategy\DomainComment. */
class DomainComment implements CommentStrategy {
    readonly warnings: string[] = [];

    exitCondition(lexer: EmailLexer, openedParenthesis: number): boolean {
        return !(openedParenthesis === 0 && lexer.isNextToken(S_DOT));
    }

    endOfLoopValidations(lexer: EmailLexer): Result {
        if (!lexer.isNextToken(S_DOT)) {
            return invalid('ExpectingATEXT');
        }

        return VALID;
    }
}

/** Parser\Comment. */
class Comment extends PartParser {
    private openedParenthesis = 0;

    constructor(
        lexer: EmailLexer,
        private readonly strategy: CommentStrategy,
    ) {
        super(lexer);
    }

    parse(): Result {
        if (this.lexer.current.type === S_OPENPARENTHESIS) {
            this.openedParenthesis++;
            if (!this.lexer.find(S_CLOSEPARENTHESIS)) {
                return invalid('UnclosedComment');
            }
        }
        if (this.lexer.current.type === S_CLOSEPARENTHESIS) {
            return invalid('UnOpenedComment');
        }

        this.warnings.push('Comment');

        let moreTokens = true;
        while (this.strategy.exitCondition(this.lexer, this.openedParenthesis) && moreTokens) {
            if (this.lexer.isNextToken(S_OPENPARENTHESIS)) {
                this.openedParenthesis++;
            }
            this.warnEscaping();
            if (this.lexer.isNextToken(S_CLOSEPARENTHESIS)) {
                this.openedParenthesis--;
            }
            moreTokens = this.lexer.moveNext();
        }

        if (this.openedParenthesis >= 1) {
            return invalid('UnclosedComment');
        }
        if (this.openedParenthesis < 0) {
            return invalid('UnOpenedComment');
        }

        const result = this.strategy.endOfLoopValidations(this.lexer);
        this.warnings.push(...this.strategy.warnings);

        return result;
    }

    private warnEscaping(): void {
        if (this.lexer.current.type !== S_BACKSLASH) {
            return;
        }
        if (!this.lexer.isNextTokenAny([S_SP, S_HTAB, C_DEL])) {
            return;
        }
        this.warnings.push('QuotedPart');
    }
}

/** Parser\DoubleQuote. */
class DoubleQuote extends PartParser {
    private static readonly SPECIAL = [S_CR, S_HTAB, S_LF];
    private static readonly INVALID = [C_NUL, S_HTAB, S_CR, S_LF];

    parse(): Result {
        const validQuotedString = this.checkDQUOTE();
        if (!validQuotedString.valid) {
            return validQuotedString;
        }

        let setSpecialsWarning = true;
        this.lexer.moveNext();

        while (this.lexer.current.type !== S_DQUOTE && this.lexer.current.type !== S_EMPTY) {
            if (DoubleQuote.SPECIAL.includes(this.lexer.current.type) && setSpecialsWarning) {
                this.warnings.push('CFWSWithFWS');
                setSpecialsWarning = false;
            }
            if (this.lexer.current.type === S_BACKSLASH && this.lexer.isNextToken(S_DQUOTE)) {
                this.lexer.moveNext();
            }
            this.lexer.moveNext();

            if (!this.escaped() && DoubleQuote.INVALID.includes(this.lexer.current.type)) {
                return invalid('ExpectingATEXT');
            }
        }

        const prev = this.lexer.previous;
        if (prev.type === S_BACKSLASH) {
            const again = this.checkDQUOTE();
            if (!again.valid) {
                return again;
            }
        }
        if (!this.lexer.isNextToken(S_AT) && prev.type !== S_BACKSLASH) {
            return invalid('ExpectingATEXT');
        }

        return VALID;
    }

    private checkDQUOTE(): Result {
        const previous = this.lexer.previous;
        if (this.lexer.isNextToken(GENERIC) && previous.type === GENERIC) {
            return invalid('ExpectingATEXT');
        }
        if (!this.lexer.find(S_DQUOTE)) {
            return invalid('UnclosedQuotedString');
        }
        this.warnings.push('QuotedString');

        return VALID;
    }
}

/** Parser\LocalPart. */
class LocalPart extends PartParser {
    private static readonly INVALID_TOKENS = [S_COMMA, S_CLOSEBRACKET, S_OPENBRACKET, S_GREATERTHAN, S_LOWERTHAN, S_COLON, S_SEMICOLON, INVALID];

    localPart = '';

    parse(): Result {
        this.lexer.clearRecorded();
        this.lexer.startRecording();

        while (this.lexer.current.type !== S_AT && this.lexer.current.type !== S_EMPTY) {
            if (this.hasDotAtStart()) {
                return invalid('DotAtStart');
            }

            if (this.lexer.current.type === S_DQUOTE) {
                const dquote = this.parseDoubleQuote();
                if (!dquote.valid) {
                    return dquote;
                }
            }

            if (this.lexer.current.type === S_OPENPARENTHESIS || this.lexer.current.type === S_CLOSEPARENTHESIS) {
                const comments = this.parseComments();
                if (!comments.valid) {
                    return comments;
                }
            }

            if (this.lexer.current.type === S_DOT && this.lexer.isNextToken(S_DOT)) {
                return invalid('ConsecutiveDot');
            }

            if (this.lexer.current.type === S_DOT && this.lexer.isNextToken(S_AT)) {
                return invalid('DotAtEnd');
            }

            const escaping = this.validateEscaping();
            if (!escaping.valid) {
                return escaping;
            }

            if (LocalPart.INVALID_TOKENS.includes(this.lexer.current.type)) {
                return invalid('ExpectingATEXT');
            }

            const fws = this.parseLocalFWS();
            if (!fws.valid) {
                return fws;
            }

            this.lexer.moveNext();
        }

        this.lexer.stopRecording();
        this.localPart = this.lexer.getAccumulatedValues().replace(/@+$/, '');
        if (byteLength(this.localPart) > 64) {
            this.warnings.push('LocalTooLong');
        }

        return VALID;
    }

    private parseLocalFWS(): Result {
        const foldingWS = new FoldingWhiteSpace(this.lexer);
        const result = foldingWS.parse();
        if (result.valid) {
            this.warnings.push(...foldingWS.warnings);
        }

        return result;
    }

    private hasDotAtStart(): boolean {
        return this.lexer.current.type === S_DOT && this.lexer.previous.type === S_EMPTY;
    }

    private parseDoubleQuote(): Result {
        const parser = new DoubleQuote(this.lexer);
        const result = parser.parse();
        this.warnings.push(...parser.warnings);

        return result;
    }

    private parseComments(): Result {
        const parser = new Comment(this.lexer, new LocalComment());
        const result = parser.parse();
        this.warnings.push(...parser.warnings);

        return result;
    }

    private validateEscaping(): Result {
        if (this.lexer.current.type !== S_BACKSLASH) {
            return VALID;
        }
        if (this.lexer.isNextToken(GENERIC)) {
            return invalid('ExpectingATEXT');
        }

        return VALID;
    }
}

/** UTF-8 bytes as a binary string, for code that PHP runs on bytes. */
function bytes(value: string): string {
    return Buffer.from(value, 'utf8').toString('latin1');
}

/** Parser\DomainLiteral. */
class DomainLiteral extends PartParser {
    private static readonly IPV4_REGEX = /\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    private static readonly OBSOLETE_WARNINGS = [INVALID, C_DEL, S_LF, S_BACKSLASH];

    parse(): Result {
        this.addTagWarnings();

        let ipv6Tag = false;
        let addressLiteral = '';
        do {
            if (this.lexer.current.type === C_NUL) {
                return invalid('ExpectingDTEXT');
            }

            if (DomainLiteral.OBSOLETE_WARNINGS.includes(this.lexer.current.type)) {
                this.warnings.push('ObsoleteDTEXT');
            }

            if (this.lexer.isNextTokenAny([S_OPENBRACKET])) {
                return invalid('ExpectingDTEXT');
            }

            if (this.lexer.isNextTokenAny([S_HTAB, S_SP, CRLF])) {
                this.warnings.push('CFWSWithFWS');
                this.parseFWS();
            }

            if (this.lexer.isNextToken(S_CR)) {
                return invalid('CRNoLF');
            }

            if (this.lexer.current.type === S_BACKSLASH) {
                return invalid('UnusualElements');
            }
            if (this.lexer.current.type === S_IPV6TAG) {
                ipv6Tag = true;
            }

            if (this.lexer.current.type === S_CLOSEBRACKET) {
                break;
            }

            addressLiteral += this.lexer.current.value;
        } while (this.lexer.moveNext());

        // PHP runs the rest on bytes.
        let literal = bytes(addressLiteral).replaceAll('[', '');
        if (!this.checkIPV4Tag(literal)) {
            return VALID;
        }
        literal = this.convertIPv4ToIPv6(literal);
        if (!ipv6Tag) {
            this.warnings.push('DomainLiteral');

            return VALID;
        }

        this.warnings.push('AddressLiteral');
        this.checkIPV6Tag(literal);

        return VALID;
    }

    private checkIPV6Tag(addressLiteral: string, maxGroups = 8): void {
        if (this.lexer.previous.type === S_COLON) {
            this.warnings.push('IPV6ColonEnd');
        }

        const ipv6 = addressLiteral.slice(5);
        const matchesIP = ipv6.split(':');
        const groupCount = matchesIP.length;
        const colons = ipv6.indexOf('::');

        if (matchesIP.some((group) => !/^[0-9A-Fa-f]{0,4}\n?$/.test(group))) {
            this.warnings.push('IPV6BadChar');
        }

        if (colons === -1) {
            if (groupCount !== maxGroups) {
                this.warnings.push('IPV6GroupCount');
            }

            return;
        }

        if (colons !== ipv6.lastIndexOf('::')) {
            this.warnings.push('IPV6DoubleColon');

            return;
        }

        if (colons === 0 || colons === ipv6.length - 2) {
            ++maxGroups;
        }

        if (groupCount > maxGroups) {
            this.warnings.push('IPV6MaxGroups');
        } else if (groupCount === maxGroups) {
            this.warnings.push('IPV6Deprecated');
        }
    }

    private convertIPv4ToIPv6(addressLiteralIPv4: string): string {
        const match = DomainLiteral.IPV4_REGEX.exec(addressLiteralIPv4);
        if (match !== null) {
            const index = addressLiteralIPv4.lastIndexOf(match[0]);
            if (index > 0) {
                return addressLiteralIPv4.slice(0, index) + '0:0';
            }
        }

        return addressLiteralIPv4;
    }

    private checkIPV4Tag(addressLiteral: string): boolean {
        const match = DomainLiteral.IPV4_REGEX.exec(addressLiteral);
        if (match !== null) {
            const index = addressLiteral.lastIndexOf(match[0]);
            if (index === 0) {
                this.warnings.push('AddressLiteral');

                return false;
            }
        }

        return true;
    }

    private addTagWarnings(): void {
        if (this.lexer.isNextToken(S_COLON)) {
            this.warnings.push('IPV6ColonStart');
        }
        if (this.lexer.isNextToken(S_IPV6TAG)) {
            const lexer = this.lexer.clone();
            lexer.moveNext();
            if (lexer.isNextToken(S_DOUBLECOLON)) {
                this.warnings.push('IPV6ColonStart');
            }
        }
    }
}

/** Parser\DomainPart. */
class DomainPart extends PartParser {
    private static readonly DOMAIN_MAX_LENGTH = 253;
    private static readonly LABEL_MAX_LENGTH = 63;

    domainPart = '';
    private label = '';

    parse(): Result {
        this.lexer.clearRecorded();
        this.lexer.startRecording();

        this.lexer.moveNext();

        const domainChecks = this.performDomainStartChecks();
        if (!domainChecks.valid) {
            return domainChecks;
        }

        if (this.lexer.current.type === S_AT) {
            return invalid('ConsecutiveAt');
        }

        const result = this.doParseDomainPart();
        if (!result.valid) {
            return result;
        }

        const end = this.checkEndOfDomain();
        if (!end.valid) {
            return end;
        }

        this.lexer.stopRecording();
        this.domainPart = this.lexer.getAccumulatedValues();

        if (byteLength(this.domainPart) > DomainPart.DOMAIN_MAX_LENGTH) {
            return invalid('DomainTooLong');
        }

        return VALID;
    }

    private checkEndOfDomain(): Result {
        const prev = this.lexer.previous;
        if (prev.type === S_DOT) {
            return invalid('DotAtEnd');
        }
        if (prev.type === S_HYPHEN) {
            return invalid('DomainHyphened');
        }
        if (this.lexer.current.type === S_SP) {
            return invalid('CRLFAtTheEnd');
        }

        return VALID;
    }

    private performDomainStartChecks(): Result {
        const invalidTokens = this.checkInvalidTokensAfterAT();
        if (!invalidTokens.valid) {
            return invalidTokens;
        }

        const missingDomain = this.checkEmptyDomain();
        if (!missingDomain.valid) {
            return missingDomain;
        }

        if (this.lexer.current.type === S_OPENPARENTHESIS) {
            this.warnings.push('DeprecatedComment');
        }

        return VALID;
    }

    private checkEmptyDomain(): Result {
        const thereIsNoDomain = this.lexer.current.type === S_EMPTY || (this.lexer.current.type === S_SP && !this.lexer.isNextToken(GENERIC));
        if (thereIsNoDomain) {
            return invalid('NoDomainPart');
        }

        return VALID;
    }

    private checkInvalidTokensAfterAT(): Result {
        if (this.lexer.current.type === S_DOT) {
            return invalid('DotAtStart');
        }
        if (this.lexer.current.type === S_HYPHEN) {
            return invalid('DomainHyphened');
        }

        return VALID;
    }

    private parseComments(): Result {
        const parser = new Comment(this.lexer, new DomainComment());
        const result = parser.parse();
        this.warnings.push(...parser.warnings);

        return result;
    }

    private doParseDomainPart(): Result {
        let tldMissing = true;
        let hasComments = false;
        let domain = '';
        do {
            const prev = this.lexer.previous;

            const notAllowedChars = this.checkNotAllowedChars(this.lexer.current);
            if (!notAllowedChars.valid) {
                return notAllowedChars;
            }

            if (this.lexer.current.type === S_OPENPARENTHESIS || this.lexer.current.type === S_CLOSEPARENTHESIS) {
                hasComments = true;
                const comments = this.parseComments();
                if (!comments.valid) {
                    return comments;
                }
            }

            const dots = this.checkConsecutiveDots();
            if (!dots.valid) {
                return dots;
            }

            if (this.lexer.current.type === S_OPENBRACKET) {
                const literal = this.parseDomainLiteral();
                this.addTLDWarnings(tldMissing);
                if (!literal.valid) {
                    return literal;
                }

                this.lexer.moveNext();
                const next: Token = this.lexer.current; // a fresh read: TS keeps the narrowing across moveNext()
                if (next.type !== S_EMPTY) {
                    return invalid('ExpectingATEXT');
                }

                return literal;
            }

            const labelCheck = this.checkLabelLength();
            if (!labelCheck.valid) {
                return labelCheck;
            }

            const fws = this.parseFWS();
            if (!fws.valid) {
                return fws;
            }

            domain += this.lexer.current.value;

            if (this.lexer.current.type === S_DOT && this.lexer.isNextToken(GENERIC)) {
                tldMissing = false;
            }

            const exceptions = this.checkDomainPartExceptions(prev, hasComments);
            if (!exceptions.valid) {
                return exceptions;
            }
            this.lexer.moveNext();
        } while (this.lexer.current.type !== S_EMPTY);

        const labelCheck = this.checkLabelLength(true);
        if (!labelCheck.valid) {
            return labelCheck;
        }
        this.addTLDWarnings(tldMissing);

        this.domainPart = domain;

        return VALID;
    }

    private checkNotAllowedChars(token: Token): Result {
        if (token.type === S_BACKSLASH || token.type === S_SLASH) {
            return invalid('CharNotAllowed');
        }

        return VALID;
    }

    private parseDomainLiteral(): Result {
        if (!this.lexer.find(S_CLOSEBRACKET)) {
            return invalid('ExpectingDomainLiteralClose');
        }

        const parser = new DomainLiteral(this.lexer);
        const result = parser.parse();
        this.warnings.push(...parser.warnings);

        return result;
    }

    private checkDomainPartExceptions(prev: Token, hasComments: boolean): Result {
        if (this.lexer.current.type === S_OPENBRACKET && prev.type !== S_AT) {
            return invalid('ExpectingATEXT');
        }
        if (this.lexer.current.type === S_HYPHEN && this.lexer.isNextToken(S_DOT)) {
            return invalid('DomainHyphened');
        }
        if (this.lexer.current.type === S_BACKSLASH && this.lexer.isNextToken(GENERIC)) {
            return invalid('ExpectingATEXT');
        }

        const type = this.lexer.current.type;
        const validToken = type === GENERIC || type === S_HYPHEN || type === S_DOT || (hasComments && (type === S_OPENPARENTHESIS || type === S_CLOSEPARENTHESIS));
        if (!validToken) {
            return invalid('ExpectingATEXT');
        }

        return VALID;
    }

    private checkLabelLength(isEndOfDomain = false): Result {
        if (this.lexer.current.type === S_DOT || isEndOfDomain) {
            if (this.isLabelTooLong(this.label)) {
                return invalid('LabelTooLong');
            }
            this.label = '';
        }
        this.label += this.lexer.current.value;

        return VALID;
    }

    private isLabelTooLong(label: string): boolean {
        if (/[^\x00-\x7F]/.test(label)) {
            return idnLabelTooLong(label);
        }

        return label.length > DomainPart.LABEL_MAX_LENGTH;
    }

    private addTLDWarnings(isTLDMissing: boolean): void {
        if (isTLDMissing) {
            this.warnings.push('TLD');
        }
    }
}

/** EmailParser (and its Parser base): the RFC 5321/5322 parse behind RFCValidation. */
function parseEmail(email: string): { result: Result; warnings: string[] } {
    const lexer = new EmailLexer();
    const warnings: string[] = [];
    let localPart = '';
    let domainPart = '';

    const parse = (): Result => {
        lexer.setInput(email);
        if (lexer.hasInvalidTokens()) {
            return invalid('ExpectingATEXT');
        }

        // preLeftParsing(): hasAtToken() is true unless the first token is "@".
        lexer.moveNext();
        lexer.moveNext();
        if (lexer.current.type === S_AT) {
            return invalid('NoLocalPart');
        }

        const local = new LocalPart(lexer);
        const localResult = local.parse();
        localPart = local.localPart;
        warnings.unshift(...local.warnings);
        if (!localResult.valid) {
            return localResult;
        }

        const domain = new DomainPart(lexer);
        const domainResult = domain.parse();
        domainPart = domain.domainPart;
        warnings.unshift(...domain.warnings);
        if (!domainResult.valid) {
            return domainResult;
        }

        return VALID;
    };

    const result = parse();
    if (byteLength(`${localPart}@${domainPart}`) > 254) {
        warnings.push('EmailTooLong');
    }

    return { result, warnings };
}

/** RFCValidation (strict = NoRFCWarningsValidation: also no warnings). */
function rfcValidation(email: string, strict: boolean): boolean {
    const { result, warnings } = parseEmail(email);
    if (!result.valid) {
        return false;
    }

    return !strict || warnings.length === 0;
}

// --- idn_to_ascii(label, IDNA_DEFAULT, INTL_IDNA_VARIANT_UTS46) & IDNA_ERROR_LABEL_TOO_LONG ---

const PUNYCODE_BASE = 36;
const PUNYCODE_TMIN = 1;
const PUNYCODE_TMAX = 26;
const PUNYCODE_SKEW = 38;
const PUNYCODE_DAMP = 700;

function punycodeAdapt(delta: number, numPoints: number, firstTime: boolean): number {
    let d = firstTime ? Math.floor(delta / PUNYCODE_DAMP) : delta >> 1;
    d += Math.floor(d / numPoints);
    let k = 0;
    while (d > ((PUNYCODE_BASE - PUNYCODE_TMIN) * PUNYCODE_TMAX) >> 1) {
        d = Math.floor(d / (PUNYCODE_BASE - PUNYCODE_TMIN));
        k += PUNYCODE_BASE;
    }

    return k + Math.floor(((PUNYCODE_BASE - PUNYCODE_TMIN + 1) * d) / (d + PUNYCODE_SKEW));
}

/** RFC 3492 encoding; only its length matters here. */
function punycodeEncode(input: string): string {
    const codePoints = Array.from(input, (ch) => ch.codePointAt(0) ?? 0);
    const digit = (d: number): string => String.fromCharCode(d + 22 + 75 * (d < 26 ? 1 : 0));
    let output = codePoints
        .filter((cp) => cp < 0x80)
        .map((cp) => String.fromCharCode(cp))
        .join('');
    const basic = output.length;
    let handled = basic;
    if (basic > 0) {
        output += '-';
    }

    let n = 0x80;
    let delta = 0;
    let bias = 72;
    while (handled < codePoints.length) {
        const m = Math.min(...codePoints.filter((cp) => cp >= n));
        delta += (m - n) * (handled + 1);
        n = m;
        for (const cp of codePoints) {
            if (cp < n) {
                delta++;
            }
            if (cp === n) {
                let q = delta;
                for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
                    const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
                    if (q < t) {
                        break;
                    }
                    output += digit(t + ((q - t) % (PUNYCODE_BASE - t)));
                    q = Math.floor((q - t) / (PUNYCODE_BASE - t));
                }
                output += digit(q);
                bias = punycodeAdapt(delta, handled + 1, handled === basic);
                delta = 0;
                handled++;
            }
        }
        delta++;
        n++;
    }

    return output;
}

/**
 * Whether ICU's UTS #46 toASCII (transitional, as PHP's IDNA_DEFAULT) flags a
 * label longer than 63. The mapping is approximated with NFKC + lower case.
 */
function idnLabelTooLong(label: string): boolean {
    const mapped = label
        .normalize('NFKC')
        .toLowerCase()
        .replaceAll('ß', 'ss')
        .replaceAll('ς', 'σ')
        .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
        .replace(/[。．｡]/g, '.')
        .normalize('NFC');

    return mapped.split('.').some((part) => {
        const ascii = /^[\x00-\x7F]*$/.test(part) ? part : `xn--${punycodeEncode(part)}`;

        return ascii.length > 63;
    });
}

// --- FILTER_VALIDATE_EMAIL (php-src ext/filter/logical_filters.c) ---

/**
 * The pattern without its two leading lookaheads (checked by quotedRunsTooLong)
 * and with `(?:(?:(?:xn--)?L\.){1,126}){1,}` flattened to the same language
 * `(?:L\.)+`, so JS (which has no backtrack limit) stays linear.
 */
function filterRegex(unicode: boolean): RegExp {
    const extra = unicode ? String.raw`\p{L}\p{N}` : '';
    const atom = String.raw`[\x21\x23-\x27\x2A\x2B\x2D\x2F-\x39\x3D\x3F\x5E-\x7E${extra}]+`;
    const quoted = String.raw`\x22(?:[\x01-\x08\x0B\x0C\x0E-\x1F\x21\x23-\x5B\x5D-\x7F${extra}]|(?:\x5C[\x00-\x7F]))*\x22`;
    const word = `(?:(?:${atom})|(?:${quoted}))`;
    const domain = String.raw`(?:(?!.*[^.]{64,})(?:[a-z0-9]+(?:-+[a-z0-9]+)*\.)+(?:(?:[a-z][a-z0-9]*)|(?:(?:xn--)[a-z0-9]+))(?:-+[a-z0-9]+)*)`;
    const ipv4 = String.raw`(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))(?:\.(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))){3}`;
    const literal =
        String.raw`(?:\[(?:(?:IPv6:(?:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){7})|(?:(?!(?:.*[a-f0-9][:\]]){7,})(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,5})?::(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,5})?)))|` +
        String.raw`(?:(?:IPv6:(?:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){5}:)|(?:(?!(?:.*[a-f0-9]:){5,})(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,3})?::(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,3}:)?)))?` +
        ipv4 +
        String.raw`))\])`;

    return new RegExp(`^${word}(?:\\.${word})*@(?:${domain}|${literal})$`, unicode ? 'ius' : 'is');
}

const FILTER_REGEX = filterRegex(false);
const FILTER_REGEX_UNICODE = filterRegex(true);
const ESCAPABLE = /^[\x00-\x7E]$/iu;

/**
 * The pattern's leading `(?!X{255,})(?!X{65,}@)` with
 * X = `\x22?(?:\x5C[\x00-\x7E]|[^\x5C\x22])\x22?`, as a linear scan: the most
 * X matches that reach each position.
 */
function quotedRunsTooLong(chars: string[], unicode: boolean): boolean {
    const n = chars.length;
    const best = new Array<number>(n + 1).fill(-1);
    best[0] = 0;
    const reach = (to: number, count: number): void => {
        if (count > best[to]) {
            best[to] = count;
        }
    };
    const escapable = (ch: string): boolean => (unicode ? ESCAPABLE.test(ch) : (ch.codePointAt(0) ?? 0) <= 0x7e);

    for (let i = 0; i <= n; i++) {
        const count = best[i];
        if (count < 0) {
            continue;
        }
        if (count >= 255 || (count >= 65 && chars[i] === '@')) {
            return true;
        }
        const starts = chars[i] === '"' ? [i, i + 1] : [i];
        for (const j of starts) {
            if (j >= n) {
                continue;
            }
            let end = -1;
            if (chars[j] === '\\') {
                if (j + 1 < n && escapable(chars[j + 1])) {
                    end = j + 2;
                }
            } else if (chars[j] !== '"') {
                end = j + 1;
            }
            if (end < 0) {
                continue;
            }
            reach(end, count + 1);
            if (end < n && chars[end] === '"') {
                reach(end + 1, count + 1);
            }
        }
    }

    return false;
}

/** filter_var($email, FILTER_VALIDATE_EMAIL[, FILTER_FLAG_EMAIL_UNICODE]) !== false. */
function filterValidateEmail(email: string, unicode: boolean): boolean {
    if (byteLength(email) > 320) {
        return false;
    }
    if (!unicode && /[^\x00-\x7F]/.test(email)) {
        // Every class in the byte pattern is ASCII.
        return false;
    }
    if (quotedRunsTooLong(Array.from(email), unicode)) {
        return false;
    }

    return (unicode ? FILTER_REGEX_UNICODE : FILTER_REGEX).test(email);
}

// --- ValidatesAttributes::validateEmail ---

type Validation = (email: string) => boolean;

function validationFor(param: string): Validation {
    switch (param) {
        case 'strict':
            return (email) => rfcValidation(email, true);
        case 'dns':
            throw new Error('email:dns is not supported (see port/stubs/validation.md)');
        case 'spoof':
            throw new Error('email:spoof is not supported (see port/stubs/validation.md)');
        case 'filter':
            return (email) => filterValidateEmail(email, false);
        case 'filter_unicode':
            return (email) => filterValidateEmail(email, true);
        default:
            return (email) => rfcValidation(email, false);
    }
}

/**
 * Laravel's validateEmail($attribute, $value, $parameters): a string of at most
 * 254 bytes without CR/LF that passes every requested validation (RFC when none).
 */
export function validateEmailValue(value: unknown, params: string[]): boolean {
    if (typeof value !== 'string') {
        return false;
    }
    if (byteLength(value) > 254) {
        return false;
    }
    if (/[\r\n]/.test(value)) {
        return false;
    }

    const validations = [...new Set(params)].map(validationFor);
    if (validations.length === 0) {
        validations.push(validationFor('rfc'));
    }

    // MultipleValidationWithAnd (ALLOW_ALL_ERRORS) runs them all; the result is their AND.
    let result = true;
    for (const validation of validations) {
        result = validation(value) && result;
    }

    return result;
}
