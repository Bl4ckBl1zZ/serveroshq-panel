/**
 * App\Support\Integrations\Ai\AnthropicProvider (app/Support/Integrations/Ai/AnthropicProvider.php). See AiModelProvider.
 */
import { __ as t } from '@/server/laravel/translator';
import { ConnectField } from '../ConnectField';
import { AiModelProvider } from './AiModelProvider';

export class AnthropicProvider extends AiModelProvider {

    key(): string {
        return 'anthropic';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'key',
                label: t('API key'),
                help: t('Make one in the Claude Console under API keys. ServerOS lists the key’s models to check it.'),
                link: 'https://platform.claude.com/settings/keys',
                linkLabel: t('Open the Claude Console'),
                placeholder: 'sk-ant-api03-…',
                rules: ['required', 'string', 'min:20', 'max:300', 'regex:/^\\S+$/'],
            }),
        ];
    }
}
