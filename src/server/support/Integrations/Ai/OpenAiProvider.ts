/**
 * App\Support\Integrations\Ai\OpenAiProvider (app/Support/Integrations/Ai/OpenAiProvider.php). See AiModelProvider.
 */
import { __ as t } from '@/server/laravel/translator';
import { ConnectField } from '../ConnectField';
import { AiModelProvider } from './AiModelProvider';

export class OpenAiProvider extends AiModelProvider {

    key(): string {
        return 'openai';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'key',
                label: t('API key'),
                help: t('Make a project key on OpenAI’s API keys page, with access to models. ServerOS lists the key’s models to check it.'),
                link: 'https://platform.openai.com/api-keys',
                linkLabel: t('Open API keys'),
                placeholder: 'sk-proj-…',
                rules: ['required', 'string', 'min:20', 'max:300', 'regex:/^\\S+$/'],
            }),
        ];
    }
}
