import { type ErrorHandler, Injectable, signal } from '@angular/core';

// Unexpected exceptions can contain OAuth parameters or response bodies.
// Surface a recovery action without echoing raw details to the page or console.
@Injectable({ providedIn: 'root' })
export class Problems implements ErrorHandler {
  readonly message = signal('');
  readonly warning = signal('');
  handleError(): void {
    this.message.set(
      'Something went wrong in the console. Reload the page and check the last action before trying again.',
    );
  }
}
