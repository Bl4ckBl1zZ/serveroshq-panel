/**
 * App\Support\Imports\ImportFailed (app/Support/Imports/ImportFailed.php): why an import
 * couldn't read what it was given, in words for the person who gave it, and which field to fix
 * when it's one of theirs.
 */
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export class ImportFailed extends RuntimeException {
    constructor(
        message: string,
        readonly field: string | null = null,
    ) {
        super(message);
        this.name = 'ImportFailed';
    }
}
