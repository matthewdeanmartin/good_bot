import { PeoplePage } from './pages/people';
import { inject } from '@angular/core';
import type { CanActivateFn, Routes } from '@angular/router';
import { Router } from '@angular/router';
import { SessionStore } from './core/session.store';
import { CallbackPage } from './pages/callback';
import { HelpPage } from './pages/help';
import { SignInPage } from './pages/sign-in';
import { AccountsPage } from './pages/accounts';
import { ConnectionsPage } from './pages/connections';
import { CourierPage, ControlPage } from './pages/courier';
import { AuditPage } from './pages/audit';
import { PollingPage } from './pages/polling';

export const signedIn: CanActivateFn = () =>
  inject(SessionStore).signedIn() ? true : inject(Router).parseUrl('/sign-in');

// Keep the short-lived local build independent of chunks from previous builds.
export const routes: Routes = [
  { path: 'help', title: 'Cloudflare deployment · Good Bot Help', component: HelpPage },
  {
    path: 'sign-in',
    title: 'Sign in · Good Bot',
    component: SignInPage,
    canActivate: [
      () => (inject(SessionStore).signedIn() ? inject(Router).parseUrl('/accounts') : true),
    ],
  },
  { path: 'callback', title: 'Signing in · Good Bot', component: CallbackPage },
  { path: 'authorize', title: 'Authorize Dot · Good Bot', component: ConnectionsPage },
  {
    path: 'accounts',
    title: 'Accounts · Good Bot',
    component: AccountsPage,
    canActivate: [signedIn],
  },
  {
    path: 'connections',
    title: 'Dot connections · Good Bot',
    component: ConnectionsPage,
    canActivate: [signedIn],
  },
  {
    path: 'courier',
    title: 'Courier account · Good Bot',
    component: CourierPage,
    canActivate: [signedIn],
  },
  {
    path: 'polling',
    title: 'Polling · Good Bot',
    component: PollingPage,
    canActivate: [signedIn],
  },
  { path: 'control', title: 'Control · Good Bot', component: ControlPage, canActivate: [signedIn] },
  {
    path: 'people',
    title: 'People discovery · Good Bot',
    component: PeoplePage,
    canActivate: [signedIn],
  },
  { path: 'audit', title: 'Audit · Good Bot', component: AuditPage, canActivate: [signedIn] },
  { path: '', pathMatch: 'full', redirectTo: 'accounts' },
  { path: '**', redirectTo: 'accounts' },
];
