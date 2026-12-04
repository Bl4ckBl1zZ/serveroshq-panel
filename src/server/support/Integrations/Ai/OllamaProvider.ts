/**
 * App\Support\Integrations\Ai\OllamaProvider (app/Support/Integrations/Ai/OllamaProvider.php). An Ollama server the workspace runs
 * itself. See AiModelProvider.
 */
import { __ as t } from '@/server/laravel/translator';
import { Edition } from '@/server/support/Edition';
import { ConnectField } from '../ConnectField';
import { AiProviders } from '@/server/support/Ai/AiProviders';
import type { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AiModelProvider } from './AiModelProvider';

export class OllamaProvider extends AiModelProvider {
    key(): string {
        return 'ollama';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'url',
                label: t('Address'),
                secret: false,
                help: Edition.selfHosted()
                    ? t('Where Ollama listens, like http://10.0.0.5:11434. A private address needs MONITORS_ALLOW_PRIVATE=true on this ServerOS.')
                    : t('Where Ollama listens, over https, like https://ollama.example.com. Put it behind a proxy that asks for a token.'),
                placeholder: Edition.selfHosted() ? 'http://10.0.0.5:11434' : 'https://ollama.example.com',
                rules: ['required', 'string', 'max:255'],
            }),
            new ConnectField({
                key: 'token',
                label: t('Token'),
                help: t('Only when the proxy in front of Ollama asks for one. It’s sent as a bearer token.'),
                placeholder: t('Optional'),
                rules: ['nullable', 'string', 'max:300', 'regex:/^\\S*$/'],
            }),
        ];
    }

    protected override secret(credentials: Record<string, unknown>): string {
        return String(credentials.token ?? '').trim();
    }

    protected override address(credentials: Record<string, unknown>): string {
        return AiProviders.ollamaBase(String(credentials.url ?? '')) ?? String(credentials.url ?? '').trim();
    }

    protected override fieldFor(refused: boolean): string {
        return refused ? 'token' : 'url';
    }

    protected override tidy(credentials: Record<string, string>): Record<string, string> {
        return { url: this.address(credentials) };
    }

    protected override credentialsOf(key: WorkspaceAiKey): Record<string, string> {
        return { url: String(key.base_url ?? ''), token: key.key };
    }
}
