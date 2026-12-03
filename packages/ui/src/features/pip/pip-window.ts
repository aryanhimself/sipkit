/**
 * Document Picture-in-Picture: a small always-on-top window (Chrome / Edge 116+) that shows
 * the call while the user works in other tabs or apps.
 *
 * - `requestWindow()` needs a click, or Chrome's automatic picture-in-picture: while a page
 *   captures the microphone (a call), switching tabs fires the Media Session
 *   `enterpictureinpicture` action, which may open the window without a click.
 * - The window is a separate document, so the widget's stylesheets are copied into it.
 */

interface DocumentPipApi {
  requestWindow(options?: { width?: number; height?: number; disallowReturnToOpener?: boolean; preferInitialWindowPlacement?: boolean }): Promise<Window>;
  readonly window: Window | null;
}

export function documentPip(): DocumentPipApi | undefined {
  const api = (globalThis as { documentPictureInPicture?: DocumentPipApi }).documentPictureInPicture;
  if (!api || typeof api.requestWindow !== 'function') return undefined;
  // The browser opens the window only for a top-level page; in an iframe requestWindow() throws.
  return inFrame() ? undefined : api;
}

function inFrame(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true; // reading a cross-origin parent throws: that is a frame too
  }
}

export function isPipSupported(): boolean {
  return Boolean(documentPip());
}

/** CSS text of every stylesheet that applies to `el` (its document, or its shadow root for the web component). */
export function collectStyles(el: Element | null): string[] {
  if (!el) return [];
  const root = el.getRootNode() as Document | ShadowRoot;
  const out: string[] = [];
  const sheets: CSSStyleSheet[] = [];
  if ('adoptedStyleSheets' in root && Array.isArray(root.adoptedStyleSheets)) sheets.push(...root.adoptedStyleSheets);
  if (root instanceof Document || (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot)) {
    sheets.push(...Array.from(root.styleSheets));
  }
  for (const sheet of sheets) {
    try {
      out.push(Array.from(sheet.cssRules, (r) => r.cssText).join('\n'));
    } catch {
      // Cross-origin stylesheet: link it instead of reading it.
      if (sheet.href) out.push(`@import url(${JSON.stringify(sheet.href)});`);
    }
  }
  return out;
}

/** Copy styles into the picture-in-picture document and give it a neutral page. */
export function preparePipDocument(win: Window, styles: string[], title: string): HTMLElement {
  const doc = win.document;
  doc.title = title;
  for (const css of styles) {
    const style = doc.createElement('style');
    style.textContent = css;
    doc.head.append(style);
  }
  const base = doc.createElement('style');
  base.textContent = 'html,body{margin:0;height:100%;overflow:hidden}body{display:flex}#sipkit-pip{flex:1;display:flex;min-width:0}';
  doc.head.append(base);
  const mount = doc.createElement('div');
  mount.id = 'sipkit-pip';
  doc.body.append(mount);
  return mount;
}

/** Register the Media Session action Chrome uses for automatic picture-in-picture. Returns an unregister function. */
export function onAutoPip(handler: () => void): () => void {
  const ms = (globalThis as { navigator?: { mediaSession?: MediaSession } }).navigator?.mediaSession;
  if (!ms?.setActionHandler) return () => undefined;
  try {
    ms.setActionHandler('enterpictureinpicture' as MediaSessionAction, handler);
  } catch {
    return () => undefined; // action not supported by this browser
  }
  return () => {
    try {
      ms.setActionHandler('enterpictureinpicture' as MediaSessionAction, null);
    } catch {
      /* ignore */
    }
  };
}
