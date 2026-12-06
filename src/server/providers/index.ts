/**
 * The panel's own service providers that register into the Extensions seam (config/app.php's
 * providers). The web server, the worker, the console and the tests import this once per
 * process, before the first Extensions is made.
 */
import './IdentityServiceProvider';
