// Client half of the DSH taskbar badge plugin.
// It observes the same in-app session status table that powers the sidebar
// dots, aggregates user-facing sessions, and reports counts to the Host half.
window.__ModuleLoader__.load({
  id: 'dsh-taskbar-badge',
  factory() {
    const ENDPOINT = '/__dsh-taskbar-badge/report';
    const HEARTBEAT_MS = 20000;
    const RETRY_MS = 2000;

    return {
      inject: ['sessions', 'uiSession', 'uiSession:sessionStatus'],
      apply(ctx) {
        const status = ctx.uiSession?.sessionStatus ?? ctx['uiSession:sessionStatus'];
        if (!status || typeof status.subscribe !== 'function') {
          console.warn('[dsh-taskbar-badge] session status service is unavailable');
          return;
        }
        const sessions = ctx.sessions;

        let stopped = false;
        let dirty = false;
        let inflight = false;
        let retryTimer = null;
        let lastKey = '';
        let warned = false;

        function compute() {
          const snapshot = status.getSnapshot();
          const list = sessions?.list?.getSnapshot?.();
          const byId = list?.byId;
          let pending = 0;
          let completed = 0;
          for (const [id, item] of snapshot) {
            if (!item) continue;
            if (byId) {
              const row = byId[id];
              if (!row) continue;
              if (row.origin === 'subagent' || row.origin === 'side') continue;
              if (row.blank === true) continue;
            }
            if (item.pendingInteraction !== undefined) {
              pending += 1;
              continue;
            }
            if (item.completionUnread === true && item.running !== true) {
              completed += 1;
            }
          }
          return { pending, completed };
        }

        function scheduleRetry() {
          if (stopped || retryTimer !== null) return;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (stopped) return;
            dirty = true;
            void flush();
          }, RETRY_MS);
        }

        async function flush() {
          if (stopped || inflight) return;
          inflight = true;
          try {
            while (!stopped && dirty) {
              dirty = false;
              const state = compute();
              const key = state.pending + '/' + state.completed;
              lastKey = key;
              try {
                const response = await fetch(ENDPOINT, {
                  method: 'POST',
                  credentials: 'same-origin',
                  cache: 'no-store',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(state),
                });
                if (!response.ok) throw new Error('HTTP ' + response.status);
                warned = false;
              } catch (error) {
                if (stopped) return;
                if (!warned) {
                  warned = true;
                  console.warn('[dsh-taskbar-badge] report failed:', error);
                }
                dirty = true;
                scheduleRetry();
                break;
              }
              const after = compute();
              if (after.pending + '/' + after.completed !== lastKey) dirty = true;
            }
          } finally {
            inflight = false;
            if (dirty && !stopped && retryTimer === null) queueMicrotask(() => { void flush(); });
          }
        }

        function report() {
          dirty = true;
          void flush();
        }

        ctx.effect(() => {
          const offStatus = status.subscribe(report);
          const offList = sessions?.list?.subscribe ? sessions.list.subscribe(report) : () => {};
          const heartbeat = setInterval(() => {
            if (stopped) return;
            dirty = true;
            void flush();
          }, HEARTBEAT_MS);
          report();
          return () => {
            stopped = true;
            offStatus?.();
            offList?.();
            clearInterval(heartbeat);
            if (retryTimer !== null) {
              clearTimeout(retryTimer);
              retryTimer = null;
            }
          };
        }, 'taskbar-badge: session status reporter');
      },
    };
  },
});
