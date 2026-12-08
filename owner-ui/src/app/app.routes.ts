import { inject } from '@angular/core';
import type { CanActivateFn, Routes } from '@angular/router';
import { Router } from '@angular/router';
import { SessionStore } from './core/session.store';
import { AccountsPage } from './pages/accounts';
import { CallbackPage } from './pages/callback';
import { SignInPage } from './pages/sign-in';

/** Pages behind an owner session; everything else goes to sign-in. */
export const signedIn: CanActivateFn = () =>
  inject(SessionStore).signedIn() ? true : inject(Router).parseUrl('/sign-in');

export const routes: Routes = [
  {
    path: 'audit',
    title: 'Audit · good_bot',
    loadComponent: () => import('./pages/audit').then((m) => m.AuditPage),
    canActivate: [signedIn],
  },
  {
    path: 'authorize',
    loadComponent: () => import('./pages/connections').then((m) => m.ConnectionsPage),
  },
  {
    path: 'connections',
    loadComponent: () => import('./pages/connections').then((m) => m.ConnectionsPage),
    canActivate: [signedIn],
  },
  { path: 'sign-in', component: SignInPage, title: 'Sign in · good_bot' },
  { path: 'callback', component: CallbackPage, title: 'Signing in · good_bot' },
  {
    path: 'accounts',
    component: AccountsPage,
    canActivate: [signedIn],
    title: 'Accounts · good_bot',
  },
  { path: '', pathMatch: 'full', redirectTo: 'accounts' },
  { path: '**', redirectTo: 'accounts' },
];
