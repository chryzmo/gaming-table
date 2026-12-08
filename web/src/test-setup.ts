import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});

// jsdom has no pointer capture; the map and tokens use it while dragging.
if (!('setPointerCapture' in Element.prototype)) {
  Object.assign(Element.prototype, {
    setPointerCapture() {
      // Nothing to capture without a layout engine.
    },
    releasePointerCapture() {
      // As above.
    },
  });
}
