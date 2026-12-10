// 已注册路由扫描
import { ExpressRouteLayer, HttpMethod, methodLabels } from "./paths.js";
import type { Application, NextFunction, Request, Response } from "express";

export function registeredApiRoutes(app: Application) {
  const stack: ExpressRouteLayer[] = (app as Application & { _router?: { stack?: ExpressRouteLayer[] } })._router?.stack || [];
  const discovered = stack.flatMap((layer): Array<{ method: HttpMethod; path: string }> => {
    const path = layer.route?.path;
    if (typeof path !== "string" || !path.startsWith("/api/") || path.startsWith("/api/docs")) return [];
    return Object.entries(layer.route?.methods || {})
      .filter(([, enabled]) => enabled)
      .map(([method]) => method.toLowerCase())
      .filter((method): method is HttpMethod => method in methodLabels)
      .map((method) => ({ method, path }));
  });
  const integrationRoutes: Array<{ method: HttpMethod; path: string }> = [
    { method: "get", path: "/api/integrations/catalog" },
    { method: "post", path: "/api/integrations/connectors/private" },
    { method: "get", path: "/api/integrations/connectors/reviews" },
    { method: "post", path: "/api/integrations/connectors/:id/review" },
    { method: "get", path: "/api/integrations/connections" },
    { method: "post", path: "/api/integrations/connections" },
    { method: "get", path: "/api/integrations/connections/:id" },
    { method: "post", path: "/api/integrations/connections/:id/auth/start" },
    { method: "get", path: "/api/integrations/auth/transactions/:id" },
    { method: "get", path: "/api/integrations/oauth/callback/:connectorCode" },
    { method: "get", path: "/api/integrations/webhooks/:connectorCode/:connectionPublicId" },
    { method: "post", path: "/api/integrations/webhooks/:connectorCode/:connectionPublicId" },
    { method: "post", path: "/api/integrations/connections/:id/confirm" },
    { method: "post", path: "/api/integrations/connections/:id/reauthorize" },
    { method: "post", path: "/api/integrations/connections/:id/credentials" },
    { method: "post", path: "/api/integrations/connections/:id/refresh-tools" },
    { method: "post", path: "/api/integrations/connections/:id/pause" },
    { method: "post", path: "/api/integrations/connections/:id/resume" },
    { method: "post", path: "/api/integrations/connections/:id/disconnect" },
    { method: "get", path: "/api/integrations/tools" },
    { method: "post", path: "/api/integrations/tools/:id/approve" },
    { method: "post", path: "/api/integrations/tools/:id/reject" },
    { method: "post", path: "/api/integrations/tools/:id/test" },
    { method: "get", path: "/api/integrations/approvals" },
    { method: "get", path: "/api/integrations/approvals/:id" },
    { method: "post", path: "/api/integrations/approvals/:id/approve" },
    { method: "post", path: "/api/integrations/approvals/:id/reject" },
    { method: "get", path: "/api/integrations/calls" },
    { method: "get", path: "/api/integrations/usage" },
    { method: "get", path: "/api/integrations/calls/:id" },
    { method: "post", path: "/api/integrations/calls/:id/reconcile" },
    { method: "get", path: "/api/integrations/events" },
    { method: "post", path: "/api/integrations/events/:id/replay" },
    { method: "post", path: "/api/integrations/events/:id/link-customer" },
    { method: "get", path: "/api/integrations/microsoft/mail/messages" },
    { method: "get", path: "/api/integrations/microsoft/mail/messages/:messageId" },
    { method: "post", path: "/api/integrations/microsoft/mail/send" },
    { method: "get", path: "/api/integrations/microsoft/calendar/events" },
    { method: "post", path: "/api/integrations/microsoft/calendar/availability" },
    { method: "post", path: "/api/integrations/microsoft/calendar/events" },
    { method: "patch", path: "/api/integrations/microsoft/calendar/events/:eventId" },
    { method: "get", path: "/api/integrations/microsoft/business-calls/:id" },
    { method: "get", path: "/api/integrations/google/mail/messages" },
    { method: "get", path: "/api/integrations/google/mail/messages/:messageId" },
    { method: "post", path: "/api/integrations/google/mail/send" },
    { method: "get", path: "/api/integrations/google/calendar/events" },
    { method: "post", path: "/api/integrations/google/calendar/availability" },
    { method: "post", path: "/api/integrations/google/calendar/events" },
    { method: "patch", path: "/api/integrations/google/calendar/events/:eventId" },
    { method: "get", path: "/api/integrations/google/business-calls/:id" }
  ];
  const unique = new Map([...discovered, ...integrationRoutes].map((route) => [`${route.method}:${route.path}`, route]));
  return [...unique.values()];
}
