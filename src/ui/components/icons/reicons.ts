/** resources/js/components/icons/reicons.ts (the ./reicon/*.svg glob, imported one by one). */
// Filled icons from Reicon (reicon.dev, MIT; see reicon/LICENSE), copied in one by one as the new
// dashboard needs them rather than installing the whole set. The new dashboard draws them for its
// sidebar and in place of the panel's own FilledIcon set. All filled, except search-outline: a
// filled magnifier reads as a blob.
import type { FilledIconName } from './filledIcons';
import activitySvg from './reicon/activity.svg';
import addSvg from './reicon/add.svg';
import addCircleSvg from './reicon/add-circle.svg';
import archiveSvg from './reicon/archive.svg';
import bookOpenSvg from './reicon/book-open.svg';
import boxSvg from './reicon/box.svg';
import branchUpSvg from './reicon/branch-up.svg';
import cardSvg from './reicon/card.svg';
import checkSvg from './reicon/check.svg';
import chevronDownSvg from './reicon/chevron-down.svg';
import chevronRightSvg from './reicon/chevron-right.svg';
import chevronUpSvg from './reicon/chevron-up.svg';
import cloudSvg from './reicon/cloud.svg';
import codeSvg from './reicon/code.svg';
import copySvg from './reicon/copy.svg';
import databaseSvg from './reicon/database.svg';
import descendingSortingSvg from './reicon/descending-sorting.svg';
import documentSvg from './reicon/document.svg';
import documentTextSvg from './reicon/document-text.svg';
import downloadSvg from './reicon/download.svg';
import elementSvg from './reicon/element.svg';
import exportSvg from './reicon/export.svg';
import filterSvg from './reicon/filter.svg';
import folderSvg from './reicon/folder.svg';
import folder2Svg from './reicon/folder-2.svg';
import gamepadSvg from './reicon/gamepad.svg';
import giftSvg from './reicon/gift.svg';
import globalSvg from './reicon/global.svg';
import gridSvg from './reicon/grid.svg';
import handshakeSvg from './reicon/handshake.svg';
import helpCircleSvg from './reicon/help-circle.svg';
import hierarchySvg from './reicon/hierarchy.svg';
import historySvg from './reicon/history.svg';
import homeSvg from './reicon/home.svg';
import infoCircleSvg from './reicon/info-circle.svg';
import keySvg from './reicon/key.svg';
import layersSvg from './reicon/layers.svg';
import lifebuoySvg from './reicon/lifebuoy.svg';
import lockSvg from './reicon/lock.svg';
import magicStarSvg from './reicon/magic-star.svg';
import magicpenSvg from './reicon/magicpen.svg';
import moonSvg from './reicon/moon.svg';
import paletteSvg from './reicon/palette.svg';
import peopleSvg from './reicon/people.svg';
import plugSvg from './reicon/plug.svg';
import puzzleSvg from './reicon/puzzle.svg';
import radioSvg from './reicon/radio.svg';
import refreshSvg from './reicon/refresh.svg';
import rocketSvg from './reicon/rocket.svg';
import searchOutlineSvg from './reicon/search-outline.svg';
import serverSvg from './reicon/server.svg';
import settingSvg from './reicon/setting.svg';
import setting4Svg from './reicon/setting4.svg';
import shieldCheckSvg from './reicon/shield-check.svg';
import sidebarLeftSvg from './reicon/sidebar-left.svg';
import sidebarRightSvg from './reicon/sidebar-right.svg';
import smsSvg from './reicon/sms.svg';
import sparkleSvg from './reicon/sparkle.svg';
import sparklesSvg from './reicon/sparkles.svg';
import tagSvg from './reicon/tag.svg';
import taskSquareSvg from './reicon/task-square.svg';
import terminalSquareSvg from './reicon/terminal-square.svg';
import uploadSvg from './reicon/upload.svg';
import userSvg from './reicon/user.svg';
import userAddSvg from './reicon/user-add.svg';
import zipSvg from './reicon/zip.svg';

export const reiconNames = [
    'activity',
    'add',
    'add-circle',
    'archive',
    'book-open',
    'box',
    'branch-up',
    'card',
    'check',
    'chevron-down',
    'chevron-right',
    'chevron-up',
    'cloud',
    'code',
    'copy',
    'database',
    'descending-sorting',
    'document',
    'document-text',
    'download',
    'element',
    'export',
    'filter',
    'folder',
    'folder-2',
    'gamepad',
    'gift',
    'global',
    'grid',
    'handshake',
    'help-circle',
    'hierarchy',
    'history',
    'home',
    'info-circle',
    'key',
    'layers',
    'lifebuoy',
    'lock',
    'magic-star',
    'magicpen',
    'moon',
    'palette',
    'people',
    'plug',
    'puzzle',
    'radio',
    'refresh',
    'rocket',
    'search-outline',
    'server',
    'setting',
    'setting4',
    'shield-check',
    'sidebar-left',
    'sidebar-right',
    'sms',
    'sparkle',
    'sparkles',
    'tag',
    'task-square',
    'terminal-square',
    'upload',
    'user',
    'user-add',
    'zip',
] as const;

export type ReiconName = (typeof reiconNames)[number];

export const reicons: Record<ReiconName, string> = {
    'activity': activitySvg,
    'add': addSvg,
    'add-circle': addCircleSvg,
    'archive': archiveSvg,
    'book-open': bookOpenSvg,
    'box': boxSvg,
    'branch-up': branchUpSvg,
    'card': cardSvg,
    'check': checkSvg,
    'chevron-down': chevronDownSvg,
    'chevron-right': chevronRightSvg,
    'chevron-up': chevronUpSvg,
    'cloud': cloudSvg,
    'code': codeSvg,
    'copy': copySvg,
    'database': databaseSvg,
    'descending-sorting': descendingSortingSvg,
    'document': documentSvg,
    'document-text': documentTextSvg,
    'download': downloadSvg,
    'element': elementSvg,
    'export': exportSvg,
    'filter': filterSvg,
    'folder': folderSvg,
    'folder-2': folder2Svg,
    'gamepad': gamepadSvg,
    'gift': giftSvg,
    'global': globalSvg,
    'grid': gridSvg,
    'handshake': handshakeSvg,
    'help-circle': helpCircleSvg,
    'hierarchy': hierarchySvg,
    'history': historySvg,
    'home': homeSvg,
    'info-circle': infoCircleSvg,
    'key': keySvg,
    'layers': layersSvg,
    'lifebuoy': lifebuoySvg,
    'lock': lockSvg,
    'magic-star': magicStarSvg,
    'magicpen': magicpenSvg,
    'moon': moonSvg,
    'palette': paletteSvg,
    'people': peopleSvg,
    'plug': plugSvg,
    'puzzle': puzzleSvg,
    'radio': radioSvg,
    'refresh': refreshSvg,
    'rocket': rocketSvg,
    'search-outline': searchOutlineSvg,
    'server': serverSvg,
    'setting': settingSvg,
    'setting4': setting4Svg,
    'shield-check': shieldCheckSvg,
    'sidebar-left': sidebarLeftSvg,
    'sidebar-right': sidebarRightSvg,
    'sms': smsSvg,
    'sparkle': sparkleSvg,
    'sparkles': sparklesSvg,
    'tag': tagSvg,
    'task-square': taskSquareSvg,
    'terminal-square': terminalSquareSvg,
    'upload': uploadSvg,
    'user': userSvg,
    'user-add': userAddSvg,
    'zip': zipSvg,
};

/** The panel's own icons (FilledIcon), each drawn as its Reicon match on the new dashboard. */
export const filledToReicon: Partial<Record<FilledIconName, ReiconName>> = {
    activity: 'activity',
    'activity-fill': 'activity',
    archive: 'archive',
    box: 'box',
    branch: 'hierarchy',
    'branch-fill': 'hierarchy',
    check: 'check',
    'chevron-down': 'chevron-down',
    'chevron-right': 'chevron-right',
    'chevron-up': 'chevron-up',
    'circle-help': 'help-circle',
    'code-fill': 'code',
    copy: 'copy',
    'database-fill': 'database',
    'docs-fill': 'document-text',
    download: 'download',
    'file-fill': 'document',
    'filter-fill': 'filter',
    'folder-fill': 'folder',
    'gamepad-fill': 'gamepad',
    globe: 'global',
    'globe-fill': 'global',
    'help-fill': 'help-circle',
    history: 'history',
    house: 'home',
    'house-fill': 'home',
    'info-fill': 'info-circle',
    'key-fill': 'key',
    layers: 'layers',
    'layers-fill': 'layers',
    'layout-grid': 'element',
    'list-checks': 'task-square',
    'lock-fill': 'lock',
    'machines-fill': 'server',
    'mail-fill': 'sms',
    'monitors-fill': 'activity',
    'open-fill': 'export',
    'package-fill': 'box',
    plug: 'plug',
    plus: 'add',
    'plus-fill': 'add-circle',
    'projects-fill': 'folder-2',
    search: 'search-outline',
    'search-fill': 'search-outline',
    server: 'server',
    settings: 'setting',
    'settings-fill': 'setting',
    'setup-fill': 'task-square',
    sidebar: 'sidebar-left',
    sliders: 'setting4',
    sort: 'descending-sorting',
    'sort-fill': 'descending-sorting',
    'sparkle-fill': 'magic-star',
    sparkles: 'sparkles',
    table: 'grid',
    'table-fill': 'grid',
    'tag-fill': 'tag',
    'terminal-fill': 'terminal-square',
    'update-fill': 'refresh',
    'upload-fill': 'upload',
    user: 'user',
    'user-fill': 'user',
    'user-plus': 'user-add',
    'zip-fill': 'zip',
};
