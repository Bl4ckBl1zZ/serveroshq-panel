/**
 * Laravel's PHP translation groups per locale (validation, passwords, sign-in), converted
 * to JSON once by port/scripts/fixtures/validation/lang.php. The JSON files next to this
 * are their source now: edit them, and add a new group's import here.
 */
import en_auth from './en/auth.json';
import en_pagination from './en/pagination.json';
import en_passwords from './en/passwords.json';
import en_validation from './en/validation.json';
import es_actions from './es/actions.json';
import es_auth from './es/auth.json';
import es_http_statuses from './es/http-statuses.json';
import es_pagination from './es/pagination.json';
import es_passwords from './es/passwords.json';
import es_validation from './es/validation.json';
import de_actions from './de/actions.json';
import de_auth from './de/auth.json';
import de_http_statuses from './de/http-statuses.json';
import de_pagination from './de/pagination.json';
import de_passwords from './de/passwords.json';
import de_validation from './de/validation.json';
import hi_actions from './hi/actions.json';
import hi_auth from './hi/auth.json';
import hi_http_statuses from './hi/http-statuses.json';
import hi_pagination from './hi/pagination.json';
import hi_passwords from './hi/passwords.json';
import hi_validation from './hi/validation.json';
import ko_actions from './ko/actions.json';
import ko_auth from './ko/auth.json';
import ko_http_statuses from './ko/http-statuses.json';
import ko_pagination from './ko/pagination.json';
import ko_passwords from './ko/passwords.json';
import ko_validation from './ko/validation.json';
import zh_CN_actions from './zh-CN/actions.json';
import zh_CN_auth from './zh-CN/auth.json';
import zh_CN_http_statuses from './zh-CN/http-statuses.json';
import zh_CN_pagination from './zh-CN/pagination.json';
import zh_CN_passwords from './zh-CN/passwords.json';
import zh_CN_validation from './zh-CN/validation.json';

export type LangLines = { [key: string]: string | LangLines } | string[];

export const groups: Record<string, Record<string, LangLines>> = {
    'en': {
        'auth': en_auth as LangLines,
        'pagination': en_pagination as LangLines,
        'passwords': en_passwords as LangLines,
        'validation': en_validation as LangLines,
    },
    'es': {
        'actions': es_actions as LangLines,
        'auth': es_auth as LangLines,
        'http-statuses': es_http_statuses as LangLines,
        'pagination': es_pagination as LangLines,
        'passwords': es_passwords as LangLines,
        'validation': es_validation as LangLines,
    },
    'de': {
        'actions': de_actions as LangLines,
        'auth': de_auth as LangLines,
        'http-statuses': de_http_statuses as LangLines,
        'pagination': de_pagination as LangLines,
        'passwords': de_passwords as LangLines,
        'validation': de_validation as LangLines,
    },
    'hi': {
        'actions': hi_actions as LangLines,
        'auth': hi_auth as LangLines,
        'http-statuses': hi_http_statuses as LangLines,
        'pagination': hi_pagination as LangLines,
        'passwords': hi_passwords as LangLines,
        'validation': hi_validation as LangLines,
    },
    'ko': {
        'actions': ko_actions as LangLines,
        'auth': ko_auth as LangLines,
        'http-statuses': ko_http_statuses as LangLines,
        'pagination': ko_pagination as LangLines,
        'passwords': ko_passwords as LangLines,
        'validation': ko_validation as LangLines,
    },
    'zh-CN': {
        'actions': zh_CN_actions as LangLines,
        'auth': zh_CN_auth as LangLines,
        'http-statuses': zh_CN_http_statuses as LangLines,
        'pagination': zh_CN_pagination as LangLines,
        'passwords': zh_CN_passwords as LangLines,
        'validation': zh_CN_validation as LangLines,
    },
};
