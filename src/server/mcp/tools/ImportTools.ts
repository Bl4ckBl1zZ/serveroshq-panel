/** App\Mcp\Tools\ImportTools: reading another platform's setup, to move it into ServerOS. */
import type { ToolGroup } from '../ToolGroup';
import { GetImport } from './Import/GetImport';
import { ImportFromDokploy } from './Import/ImportFromDokploy';
import { MoveImport } from './Import/MoveImport';

export const ImportTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\ImportTools',
    tools: () => [ImportFromDokploy, GetImport, MoveImport],
};
