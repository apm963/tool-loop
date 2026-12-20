// Loaded before the app, as a plain script with nothing to import, so that it
// still works when the app's own code fails to load or to start. Its one job:
// never leave someone looking at a blank screen. If the app crashes while
// starting, or takes far too long, it says so and offers the full details,
// which are otherwise out of reach on a phone.
//
// Styles are set from here, property by property: this must not depend on the
// stylesheet having loaded, and the security policy forbids inline styles in markup.
(function () {
  'use strict';

  var SLOW_MS = 15000;
  var LAST_KEY = 'toolloop-last-crash';
  var errors = [];
  var overlay = null;
  var state = {
    /** What the app was doing when last heard from. */
    stage: 'Loading the app',
    started: false,
    errors: errors,
    /** Called by the app as it starts, so that a hang can be placed. */
    at: function (stage) {
      state.stage = stage;
    },
    /** Called by the app once its first screen is up. */
    ready: function () {
      state.started = true;
      state.stage = 'Running';
      clearTimeout(watchdog);
      if (overlay && overlay.dataset.kind === 'slow') hide();
    },
    /** Records an error the app has already explained on screen, so that its details can still be read. */
    note: function (error) {
      errors.push({ at: new Date().toISOString(), stage: state.stage, message: String((error && error.message) || error), stack: String((error && error.stack) || '') });
    },
    /** Shows everything recorded, on request (from the "You" screen). */
    showReport: function () {
      show('report');
    },
    /** The report saved by the last crash, if any, for reading after a reload. */
    lastReport: function () {
      try {
        return localStorage.getItem(LAST_KEY);
      } catch (e) {
        return null;
      }
    },
  };
  window.__toolloop = state;

  function rootEmpty() {
    var root = document.getElementById('root');
    return !root || root.childElementCount === 0;
  }

  function record(message, stack) {
    errors.push({ at: new Date().toISOString(), stage: state.stage, message: String(message), stack: stack ? String(stack) : '' });
    if (errors.length > 20) errors.shift();
    // Once the app is up, an error in the background must not take the screen
    // away from someone mid-task. It is kept, and shown only if the screen has gone.
    if (!state.started || rootEmpty()) show('crash');
    else if (overlay) refresh();
  }

  window.addEventListener(
    'error',
    function (event) {
      var target = event.target;
      // A script or stylesheet that would not load. These do not bubble; listening in the capture phase catches them.
      if (target && target !== window && (target.tagName === 'SCRIPT' || target.tagName === 'LINK')) {
        record('Could not load ' + (target.src || target.href || 'a file'), '');
        return;
      }
      var error = event.error;
      var where = event.filename ? ' (' + event.filename + ':' + event.lineno + ':' + event.colno + ')' : '';
      record((error && error.message) || event.message || 'Unknown error', (error && error.stack) || where);
    },
    true,
  );

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    record((reason && reason.message) || String(reason), reason && reason.stack);
  });

  var watchdog = setTimeout(function () {
    if (!state.started) show('slow');
  }, SLOW_MS);

  /** Everything worth knowing, as text. Leaves out the part of the address after '#', which can carry a message. */
  function report(extra) {
    var version = document.querySelector('meta[name="toolloop-version"]');
    var worker = navigator.serviceWorker && navigator.serviceWorker.controller;
    var lines = [
      'ToolLoop ' + (version ? version.content : 'unknown version'),
      'When: ' + new Date().toISOString(),
      'Stage: ' + state.stage + (state.started ? '' : ' (not started)'),
      'Address: ' + location.origin + location.pathname,
      'Installed: ' + (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ? 'yes' : 'no'),
      'Online: ' + navigator.onLine,
      'Service worker: ' + (worker ? worker.state + ' ' + worker.scriptURL : 'none in control'),
      'Browser: ' + navigator.userAgent,
    ].concat(extra || []);
    if (errors.length === 0) lines.push('', 'No errors recorded.');
    for (var i = 0; i < errors.length; i++) {
      var e = errors[i];
      lines.push('', '[' + e.at + '] while: ' + e.stage, e.message);
      if (e.stack && e.stack.indexOf(e.message) !== 0) lines.push(e.stack);
      else if (e.stack) lines.push(e.stack.slice(e.message.length).replace(/^\n/, ''));
    }
    return lines.join('\n');
  }

  /** Slower facts, added to the report when they arrive: which caches and databases exist. */
  function gather(done) {
    var extra = [];
    var pending = 0;
    function finish() {
      if (--pending <= 0) done(extra);
    }
    try {
      if (window.caches) {
        pending++;
        caches.keys().then(
          function (keys) {
            extra.push('Caches: ' + (keys.join(', ') || 'none'));
            finish();
          },
          finish,
        );
      }
      if (window.indexedDB && indexedDB.databases) {
        pending++;
        indexedDB.databases().then(
          function (list) {
            extra.push(
              'Databases: ' +
                (list
                  .map(function (d) {
                    return d.name + ' v' + d.version;
                  })
                  .join(', ') || 'none'),
            );
            finish();
          },
          finish,
        );
      }
    } catch (e) {
      // Not being able to list these is not worth a second crash.
    }
    if (pending === 0) done(extra);
  }

  function style(element, rules) {
    for (var key in rules) element.style[key] = rules[key];
    return element;
  }

  function make(tag, text, rules) {
    var element = document.createElement(tag);
    if (text) element.textContent = text;
    return style(element, rules || {});
  }

  function button(label, primary, onClick) {
    var b = make('button', label, {
      font: 'inherit',
      padding: '0.7rem 1rem',
      borderRadius: '0.6rem',
      border: '1px solid ' + (primary ? '#2dd4bf' : '#3a4543'),
      background: primary ? '#2dd4bf' : '#1c2221',
      color: primary ? '#04201c' : '#e7ecea',
      fontWeight: primary ? '700' : '400',
      cursor: 'pointer',
      width: '100%',
    });
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  var details = null;
  var extraFacts = [];

  function refresh() {
    if (details) details.textContent = report(extraFacts);
  }

  function hide() {
    if (overlay) overlay.remove();
    overlay = null;
    details = null;
  }

  /** Fetches a fresh copy of the app's files. Touches nothing the user has made. */
  function repair() {
    var jobs = [];
    try {
      if (navigator.serviceWorker) {
        jobs.push(
          navigator.serviceWorker.getRegistrations().then(function (all) {
            return Promise.all(
              all.map(function (r) {
                return r.unregister();
              }),
            );
          }),
        );
      }
      if (window.caches) {
        jobs.push(
          caches.keys().then(function (keys) {
            return Promise.all(
              keys.map(function (k) {
                return caches.delete(k);
              }),
            );
          }),
        );
      }
    } catch (e) {
      // Fall through to the reload.
    }
    var reload = function () {
      location.reload();
    };
    Promise.all(jobs).then(reload, reload);
  }

  function show(kind) {
    // A crash outranks "slow"; neither replaces a crash already on screen.
    if (overlay && (overlay.dataset.kind === 'crash' || overlay.dataset.kind === kind)) return refresh();
    hide();
    if (!document.body) return void document.addEventListener('DOMContentLoaded', function () { show(kind); });

    overlay = make('div', '', {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      overflow: 'auto',
      background: '#111514',
      color: '#e7ecea',
      font: '16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      padding: '1.5rem 1.25rem 3rem',
      boxSizing: 'border-box',
    });
    overlay.dataset.kind = kind;
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-label', 'ToolLoop problem report');
    var box = make('div', '', { maxWidth: '34rem', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '0.9rem' });
    overlay.appendChild(box);

    var titles = {
      crash: 'ToolLoop ran into a problem',
      slow: 'ToolLoop is taking too long to start',
      report: 'Error report',
    };
    box.appendChild(make('h1', titles[kind], { fontSize: '1.4rem', margin: '0', lineHeight: '1.25' }));
    if (kind === 'report') {
      box.appendChild(make('p', 'What the app has recorded since it was opened. Useful to send to whoever looks after this copy of ToolLoop.', { margin: '0' }));
    } else {
      box.appendChild(
        make(
          'p',
          kind === 'crash'
            ? 'Sorry about that. Something went wrong and the app could not carry on.'
            : 'It has not started after ' + SLOW_MS / 1000 + ' seconds. It may still be working, or it may be stuck.',
          { margin: '0' },
        ),
      );
      box.appendChild(
        make('p', 'Nothing has been deleted. Your identity, tools and circles are stored separately on this device, and nothing here touches them.', {
          margin: '0',
          color: '#a9b5b2',
        }),
      );
      box.appendChild(button('Try again', true, function () { location.reload(); }));
      box.appendChild(button('Repair the app and reload', false, repair));
      box.appendChild(
        make('p', 'Repairing fetches a fresh copy of the app itself, which fixes a broken update. It needs an internet connection.', {
          margin: '0',
          color: '#a9b5b2',
          fontSize: '0.9rem',
        }),
      );
    }

    details = make('pre', '', {
      display: kind === 'report' ? 'block' : 'none',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      background: '#0b0e0d',
      border: '1px solid #3a4543',
      borderRadius: '0.6rem',
      padding: '0.75rem',
      margin: '0',
      fontSize: '0.8rem',
      userSelect: 'text',
    });
    var copy = button('Copy the error', false, function () {
      var text = details.textContent;
      var done = function () { copy.textContent = 'Copied'; };
      var failed = function () { copy.textContent = 'Could not copy: select the text instead'; };
      try {
        navigator.clipboard.writeText(text).then(done, failed);
      } catch (e) {
        failed();
      }
    });
    copy.style.display = details.style.display;
    if (kind !== 'report') {
      var toggle = button('Show error', false, function () {
        var open = details.style.display === 'none';
        details.style.display = copy.style.display = open ? 'block' : 'none';
        toggle.textContent = open ? 'Hide error' : 'Show error';
        toggle.setAttribute('aria-expanded', String(open));
      });
      toggle.setAttribute('aria-expanded', 'false');
      box.appendChild(toggle);
    }
    box.appendChild(details);
    box.appendChild(copy);
    if (kind === 'report') box.appendChild(button('Close', true, hide));

    refresh();
    document.body.appendChild(overlay);
    gather(function (extra) {
      extraFacts = extra;
      refresh();
      // Kept for reading after a reload, when the screen that showed it is gone.
      if (kind !== 'report') {
        try {
          localStorage.setItem(LAST_KEY, report(extraFacts));
        } catch (e) {
          // Storage may be full or forbidden. The report is still on screen.
        }
      }
    });
  }
})();
