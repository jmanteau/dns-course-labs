class TerminalManager {
    constructor(panelEl) {
        this.panel = panelEl;
        this.tabs = [];
        this.activeTab = -1;
        this.expanded = false;

        // Dock position and per-dock size (px), remembered per viewer
        this.dock = 'right';
        this.sizes = {};
        try {
            this.dock = localStorage.getItem('labTermDock') || 'right';
            this.sizes = JSON.parse(localStorage.getItem('labTermSize') || '{}');
        } catch (e) { /* storage unavailable */ }
        this.applyLayout();
        window.addEventListener('resize', () => this.applyLayout());

        // One observer refits the active terminal whatever changed its size
        this.resizeObserver = new ResizeObserver(() => this.fitActive());
        this.resizeObserver.observe(this.panel.querySelector('.terminal-body'));

        this.initResizer();

        // Chrome on Windows/Linux closes the tab on Ctrl+W before the page sees it
        window.addEventListener('beforeunload', (e) => {
            if (this.tabs.some(t => !t.closed)) {
                e.preventDefault();
                e.returnValue = '';
            }
        });

        document.addEventListener('fullscreenchange', () => {
            if (document.fullscreenElement !== this.panel && navigator.keyboard && navigator.keyboard.unlock) {
                navigator.keyboard.unlock();
            }
            this.fitActive();
        });
    }

    effectiveDock() {
        return window.innerWidth < 1100 ? 'bottom' : this.dock;
    }

    defaultSize(dock) {
        return dock === 'right' ? Math.round(window.innerWidth * 0.45) : Math.round(window.innerHeight * 0.5);
    }

    clampSize(dock, size) {
        const max = (dock === 'right' ? window.innerWidth : window.innerHeight) * 0.8;
        const min = dock === 'right' ? 320 : 150;
        return Math.round(Math.max(min, Math.min(max, size)));
    }

    applyLayout() {
        const dock = this.effectiveDock();
        document.body.classList.toggle('dock-right', dock === 'right');
        document.body.classList.toggle('dock-bottom', dock === 'bottom');
        const size = this.clampSize(dock, this.sizes[dock] || this.defaultSize(dock));
        document.body.style.setProperty('--term-size', `${size}px`);
        const dockBtn = document.getElementById('terminal-dock');
        if (dockBtn) {
            dockBtn.innerHTML = this.dock === 'right' ? '&#11027;' : '&#9704;';
            dockBtn.title = this.dock === 'right' ? 'Dock terminal at the bottom' : 'Dock terminal on the right';
        }
    }

    setDock(dock) {
        this.dock = dock;
        try { localStorage.setItem('labTermDock', dock); } catch (e) { /* storage unavailable */ }
        this.applyLayout();
    }

    toggleDock() {
        this.setDock(this.dock === 'right' ? 'bottom' : 'right');
    }

    initResizer() {
        const handle = this.panel.querySelector('.terminal-resizer');
        if (!handle) return;
        handle.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            handle.setPointerCapture(e.pointerId);
            this.panel.classList.add('resizing');
            const dock = this.effectiveDock();
            const onMove = (ev) => {
                const raw = dock === 'right' ? window.innerWidth - ev.clientX : window.innerHeight - ev.clientY;
                this.sizes[dock] = this.clampSize(dock, raw);
                document.body.style.setProperty('--term-size', `${this.sizes[dock]}px`);
            };
            const onUp = () => {
                handle.removeEventListener('pointermove', onMove);
                handle.removeEventListener('pointerup', onUp);
                this.panel.classList.remove('resizing');
                try { localStorage.setItem('labTermSize', JSON.stringify(this.sizes)); } catch (e) { /* storage unavailable */ }
            };
            handle.addEventListener('pointermove', onMove);
            handle.addEventListener('pointerup', onUp);
        });
    }

    fitActive() {
        const tab = this.tabs[this.activeTab];
        if (tab && !tab.closed && tab.fitAddon && this.expanded) tab.fitAddon.fit();
    }

    async fullscreen() {
        this.expand();
        try {
            await this.panel.requestFullscreen();
            // Chromium only: lets Ctrl+W/T/N reach the shell while fullscreen
            if (navigator.keyboard && navigator.keyboard.lock) {
                await navigator.keyboard.lock(['KeyW', 'KeyT', 'KeyN']);
            }
        } catch (e) { /* fullscreen refused */ }
    }

    open(containerName) {
        const existing = this.tabs.findIndex(t => t.name === containerName && !t.closed);
        if (existing >= 0) {
            this.activate(existing);
            return;
        }

        this.expand();

        const idx = this.tabs.length;
        const tabData = {
            name: containerName,
            term: null,
            fitAddon: null,
            ws: null,
            closed: false,
            el: null,
        };

        // Create terminal instance div
        const termDiv = document.createElement('div');
        termDiv.className = 'terminal-instance';
        termDiv.id = `term-${containerName}-${idx}`;
        this.panel.querySelector('.terminal-body').appendChild(termDiv);
        tabData.el = termDiv;

        // Create xterm instance
        const term = new Terminal({
            cursorBlink: true,
            macOptionIsMeta: true,
            scrollback: 5000,
            fontSize: 13,
            fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
            theme: {
                background: '#0d1117',
                foreground: '#e6edf3',
                cursor: '#58a6ff',
                selectionBackground: 'rgba(88, 166, 255, 0.3)',
                black: '#484f58',
                red: '#f85149',
                green: '#3fb950',
                yellow: '#d29922',
                blue: '#58a6ff',
                magenta: '#bc8cff',
                cyan: '#39d353',
                white: '#e6edf3',
            },
        });

        const fitAddon = new FitAddon.FitAddon();
        term.loadAddon(fitAddon);
        term.open(termDiv);

        // Fit once layout has settled, and again once the web font has loaded (it changes cell size)
        requestAnimationFrame(() => fitAddon.fit());
        if (document.fonts) document.fonts.ready.then(() => this.fitActive());

        tabData.term = term;
        tabData.fitAddon = fitAddon;

        // WebSocket connection
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal/${containerName}`);
        ws.binaryType = 'arraybuffer';

        ws.onopen = () => {
            term.writeln(`\x1b[1;34m--- Connected to ${containerName} ---\x1b[0m\r`);
            // Send initial resize
            fitAddon.fit();
            const dims = fitAddon.proposeDimensions();
            if (dims) {
                ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
            }
        };

        ws.onmessage = (event) => {
            if (event.data instanceof ArrayBuffer) {
                term.write(new Uint8Array(event.data));
            } else {
                term.write(event.data);
            }
        };

        ws.onclose = () => {
            term.writeln('\r\n\x1b[1;31m--- Disconnected ---\x1b[0m');
        };

        ws.onerror = () => {
            term.writeln('\r\n\x1b[1;31m--- Connection error ---\x1b[0m');
        };

        term.onData(data => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(data);
            }
        });

        term.onResize(({ cols, rows }) => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'resize', cols, rows }));
            }
        });

        tabData.ws = ws;
        this.tabs.push(tabData);
        this.activate(idx);
        this.renderTabs();
    }

    activate(idx) {
        this.activeTab = idx;
        this.tabs.forEach((t, i) => {
            if (t.el) {
                t.el.classList.toggle('active', i === idx);
            }
        });
        this.renderTabs();
        const tab = this.tabs[idx];
        if (tab && tab.fitAddon && this.expanded) {
            setTimeout(() => tab.fitAddon.fit(), 50);
        }
    }

    close(idx) {
        const tab = this.tabs[idx];
        if (!tab) return;
        tab.closed = true;
        if (tab.ws) tab.ws.close();
        if (tab.term) tab.term.dispose();
        if (tab.el) tab.el.remove();

        if (this.activeTab === idx) {
            const nextOpen = this.tabs.findIndex((t, i) => i !== idx && !t.closed);
            if (nextOpen >= 0) {
                this.activate(nextOpen);
            } else {
                this.activeTab = -1;
                this.collapse();
            }
        }
        this.renderTabs();
    }

    expand() {
        this.expanded = true;
        this.panel.classList.remove('collapsed');
        this.panel.classList.add('expanded');
        document.body.classList.add('term-open');
        if (this.activeTab >= 0) {
            const tab = this.tabs[this.activeTab];
            if (tab && tab.fitAddon) setTimeout(() => tab.fitAddon.fit(), 100);
        }
    }

    collapse() {
        this.expanded = false;
        this.panel.classList.remove('expanded');
        this.panel.classList.add('collapsed');
        document.body.classList.remove('term-open');
    }

    toggle() {
        if (this.expanded) this.collapse();
        else this.expand();
    }

    renderTabs() {
        const container = this.panel.querySelector('.terminal-tabs');
        const toggle = container.querySelector('.terminal-toggle');
        // Remove old tabs
        container.querySelectorAll('.terminal-tab').forEach(el => el.remove());

        this.tabs.forEach((tab, idx) => {
            if (tab.closed) return;
            const el = document.createElement('div');
            el.className = `terminal-tab ${idx === this.activeTab ? 'active' : ''}`;
            el.innerHTML = `<span>${tab.name}</span><span class="close-tab">&times;</span>`;
            el.querySelector('span:first-child').addEventListener('click', () => this.activate(idx));
            el.querySelector('.close-tab').addEventListener('click', (e) => {
                e.stopPropagation();
                this.close(idx);
            });
            container.insertBefore(el, toggle);
        });
    }

    sendCommand(containerName, command) {
        this.open(containerName);
        setTimeout(() => {
            const tab = this.tabs.find(t => t.name === containerName && !t.closed);
            if (tab && tab.ws && tab.ws.readyState === WebSocket.OPEN) {
                tab.ws.send(command + '\n');
            }
        }, 500);
    }
}

window.TerminalManager = TerminalManager;
