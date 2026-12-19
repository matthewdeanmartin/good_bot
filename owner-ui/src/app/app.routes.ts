import { inject } from '@angular/core';
import type { CanActivateFn, Routes } from '@angular/router';
import { Router } from '@angular/router';
import { SessionStore } from './core/session.store';
import { CallbackPage } from './pages/callback';

/** Pages behind an owner session; everything else goes to sign-in. */
export const signedIn: CanActivateFn = () =>
  inject(SessionStore).signedIn() ? true : inject(Router).parseUrl('/sign-in');

export const routes: Routes = [
  {
    path: 'help',
    title: 'Cloudflare deployment · Good Bot Help',
    loadComponent: () => import('./pages/help').then((m) => m.HelpPage),
  },
  ...['control', 'courier'].map((path) => ({
    path,
    title: 'Courier · good_bot',
    loadComponent: () => import('./pages/courier').then((m) => m.CourierPage),
    canActivate: [signedIn],
  })),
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
  {
    path: 'sign-in',
    loadComponent: () => import('./pages/sign-in').then((m) => m.SignInPage),
    title: 'Sign in · good_bot',
  },
  { path: 'callback', component: CallbackPage, title: 'Signing in · good_bot' },
  {
    path: 'accounts',
    loadComponent: () => import('./pages/accounts').then((m) => m.AccountsPage),
    canActivate: [signedIn],
    title: 'Accounts · good_bot',
  },
  { path: '', pathMatch: 'full', redirectTo: 'accounts' },
  { path: '**', redirectTo: 'accounts' },
];
