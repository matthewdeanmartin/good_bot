import { OwnerApi } from './core/owner-api.service';
import type { ApplicationConfig } from '@angular/core';
import {
  provideAppInitializer,
  inject,
  ErrorHandler,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, withRouterConfig, withInMemoryScrolling } from '@angular/router';
import { routes } from './app.routes';
import { Problems } from './core/problems';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideAppInitializer(() => inject(OwnerApi).initialize()),
    { provide: ErrorHandler, useExisting: Problems },
    provideHttpClient(withInterceptors([(req, next) => next(req.clone({ timeout: 30000 }))])),
    provideRouter(
      routes,
      withRouterConfig({ resolveNavigationPromiseOnError: true }),
      withInMemoryScrolling({ scrollPositionRestoration: 'enabled' }),
    ),
  ],
};
