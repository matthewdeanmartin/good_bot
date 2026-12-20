import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

bootstrapApplication(App, appConfig).catch(() => {
  const root = document.querySelector('app-root');
  if (root)
    root.innerHTML =
      '<main class="wrap"><div class="usa-alert usa-alert--error" role="alert"><div class="usa-alert__body"><h1>Good Bot could not start</h1><p>Check that the local site is running. <a href="/">Reload the console</a></p></div></div></main>';
});
