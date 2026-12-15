import { Router, RequestHandler } from 'express';

function wrapHandler(fn: RequestHandler): RequestHandler {
  if (fn.length === 4) return fn;
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createAsyncRouter(): Router {
  const router = Router();
  const methods = ['get', 'post', 'put', 'patch', 'delete'] as const;

  for (const method of methods) {
    const orig = router[method].bind(router) as (...args: unknown[]) => Router;
    const wrapped = (path: unknown, ...handlers: unknown[]) => {
      const wrappedHandlers = handlers.map((h) => (typeof h === 'function' ? wrapHandler(h as RequestHandler) : h));
      return orig(path, ...wrappedHandlers);
    };
    (router as unknown as Record<string, unknown>)[method] = wrapped;
  }

  return router;
}
