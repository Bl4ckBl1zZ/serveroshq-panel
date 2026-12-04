/**
 * Illuminate\Routing\Middleware\SubstituteBindings: implicit route-model binding.
 * Which parameters bind to which model comes from the PHP signatures
 * (route_meta `model_bindings`). Lookup by the route's binding field
 * (`{workspace:slug}`) or the model's route key; a miss is a 404.
 */
import { resolveMorph } from '@/server/orm/Model';
import { ModelNotFoundException } from '@/server/orm/Builder';
import '@/server/models';
import type { Middleware } from '../types';

export const substituteBindings: Middleware = async (req, next) => {
    const route = req.route;
    if (!route) return next(req);
    for (const [param, phpClass] of Object.entries(route.def.modelBindings)) {
        const raw = route.parameters[param];
        if (raw === undefined || raw === null) continue;
        const cls = resolveMorph(phpClass);
        if (!cls) throw new Error(`No model registered for ${phpClass} (route parameter {${param}}).`);
        const field = route.def.bindingFields[param] ?? (cls.routeKeyName as string | null) ?? cls.primaryKey;
        const model = await cls.query().where(`${cls.table}.${field}`, raw).first();
        if (!model) throw new ModelNotFoundException(phpClass.split('\\').pop() ?? phpClass, [raw]);
        route.bound[param] = model;
    }
    return next(req);
};
