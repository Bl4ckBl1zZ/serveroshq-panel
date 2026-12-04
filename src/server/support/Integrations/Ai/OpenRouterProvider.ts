/**
 * App\Support\Integrations\Ai\OpenRouterProvider (app/Support/Integrations/Ai/OpenRouterProvider.php). See AiModelProvider.
 */
import { __ as t } from '@/server/laravel/translator';
import { ConnectField } from '../ConnectField';
import { AiModelProvider } from './AiModelProvider';

export class OpenRouterProvider extends AiModelProvider {

    key(): string {
        return 'openrouter';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'key',
                label: t('API key'),
                help: t('Make a key on OpenRouter’s keys page. A credit limit on it caps what ServerOS can spend.'),
                link: 'https://openrouter.ai/settings/keys',
                linkLabel: t('Open OpenRouter keys'),
                placeholder: 'sk-or-v1-…',
                rules: ['required', 'string', 'min:20', 'max:300', 'regex:/^\\S+$/'],
            }),
        ];
    }
}
