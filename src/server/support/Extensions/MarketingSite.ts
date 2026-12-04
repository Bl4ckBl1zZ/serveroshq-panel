/** App\Support\Extensions\MarketingSite: a package's website pages, with their own root view. */
export class MarketingSite {
    static phpClass = 'App\\Support\\Extensions\\MarketingSite';

    readonly rootView: string;
    /** Route name patterns (`site.*`) the site serves. */
    readonly routes: string[];

    constructor(args: { rootView: string; routes: string[] }) {
        this.rootView = args.rootView;
        this.routes = args.routes;
    }
}
