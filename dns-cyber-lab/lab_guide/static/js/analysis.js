// Thresholds, weights and slider ranges come from dns_internal/analysis_config.yaml
// via GET /api/analysis/config, so the dashboard and analysis.py share one source.

const escapeHtml = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const round2 = (x) => Math.round(x * 100) / 100;

class AnalysisDashboard {
    constructor(containerEl) {
        this.el = containerEl;
        this.config = null;
        this.thresholds = {};
        this.weights = {};
        this.thresholdScore = 4.5;
        this.results = null;
        this.hasData = false;
        this.loading = false;
        this._debounceTimer = null;
        this._requestSeq = 0;

        this.el.innerHTML = '<p style="color:var(--text-muted);font-size:13px;">Loading analysis settings...</p>';
        this.init();
    }

    async init() {
        try {
            const resp = await fetch('/api/analysis/config');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            this.config = await resp.json();
        } catch (e) {
            this.el.innerHTML = `<p style="color:var(--danger);font-size:13px;">Could not load analysis settings: ${escapeHtml(e.message)}</p>`;
            return;
        }
        this.resetDefaults();
        this.render();
    }

    get metrics() {
        return this.config.metrics;
    }

    resetDefaults() {
        this.thresholds = {};
        this.weights = {};
        for (const [k, m] of Object.entries(this.metrics)) {
            this.thresholds[k] = { value: m.threshold, direction: m.direction };
            this.weights[k] = m.weight;
        }
        this.thresholdScore = this.config.threshold_score;
    }

    maxPossibleScore() {
        return round2(Object.values(this.weights).reduce((a, b) => a + b, 0));
    }

    render() {
        const ss = this.config.score_slider;
        this.el.innerHTML = `
            <div class="analysis-actions">
                <button class="btn-primary" id="run-analysis">Run Analysis</button>
                <button class="btn-secondary" id="reset-analysis">Reset Defaults</button>
                <button class="btn-secondary" id="export-analysis">Export</button>
                <span id="analysis-status" style="font-size:12px;color:var(--text-muted);margin-left:8px;"></span>
            </div>
            ${this._scoringHelpHtml()}
            <div id="export-panel" class="export-panel" hidden></div>
            <div class="analysis-controls">
                <div class="control-group">
                    <h4>Detection Threshold</h4>
                    <div class="slider-row">
                        <label title="An FQDN is flagged when its score is greater than or equal to this value.">Score threshold</label>
                        <input type="range" id="threshold-score" min="${ss.min}" max="${ss.max}" step="${ss.step}" value="${this.thresholdScore}">
                        <span class="slider-value" id="threshold-score-val">${this.thresholdScore}</span>
                    </div>
                    <div class="score-need" id="score-need"></div>
                    <h4 style="margin-top:12px">Metric Thresholds</h4>
                    <div id="threshold-sliders"></div>
                </div>
                <div class="control-group">
                    <h4>Metric Weights</h4>
                    <div id="weight-sliders"></div>
                </div>
            </div>
            <div id="analysis-results"></div>
        `;

        this._renderSliders();
        this._updateScoreNeed();
        this._bindEvents();
        if (this.results) this._renderResults();
    }

    _scoringHelpHtml() {
        // Worked example built from the configured weights.
        const m = this.metrics;
        const ex = round2(m.entropy.weight + m.vowel_ratio.weight + m.payload_size.weight);
        return `
            <details class="scoring-help">
                <summary>How scoring works</summary>
                <ol>
                    <li>For each FQDN, every metric is checked against its threshold. The arrow (&gt; or &lt;) shows which side counts as abnormal.</li>
                    <li>Each metric that crosses its threshold adds its weight to that FQDN's score. Score = &Sigma; weights of the metrics that crossed.</li>
                    <li>An FQDN is flagged when its score is greater than or equal to the score threshold.</li>
                    <li>An SLD is listed when at least one of its FQDNs is flagged. Its displayed score is the average over <em>all</em> its FQDNs, so it can be below the threshold. "Max FQDN score" shows the FQDN that got it listed.</li>
                </ol>
                <p><strong>Example</strong> with the default weights: an FQDN with entropy 4.6 (&gt; ${m.entropy.threshold}, +${m.entropy.weight}),
                   vowel ratio 0.1 (&lt; ${m.vowel_ratio.threshold}, +${m.vowel_ratio.weight}) and a 92-byte name (&gt; ${m.payload_size.threshold}, +${m.payload_size.weight})
                   scores ${ex} from these three metrics alone.</p>
                <p><strong>Key indicators</strong> show the average weight each metric added per FQDN of the SLD; they add up to the average score.
                   The average score is red when it reaches the threshold (most FQDNs agree), orange from half the threshold, green below
                   (a few odd FQDNs: often a false positive).</p>
                <p><strong>Tuning:</strong> raise a weight to trust that metric more. Move a threshold to change what counts as abnormal.
                   Raise the score threshold to need more metrics to agree. Hover a slider label for what the metric measures.</p>
            </details>
        `;
    }

    _renderSliders() {
        const thresholdContainer = this.el.querySelector('#threshold-sliders');
        const weightContainer = this.el.querySelector('#weight-sliders');
        const ws = this.config.weight_slider;
        let thresholdHtml = '';
        let weightHtml = '';

        for (const [key, m] of Object.entries(this.metrics)) {
            const dir = m.direction === 'greater' ? '&gt;' : '&lt;';
            const tip = escapeHtml(`${key}: ${m.description}`);
            thresholdHtml += `
                <div class="slider-row">
                    <label title="${tip}">${escapeHtml(m.label)} (${dir})</label>
                    <input type="range" data-key="${key}" class="threshold-slider"
                           min="${m.min}" max="${m.max}" step="${m.step}"
                           value="${this.thresholds[key].value}">
                    <span class="slider-value" id="tv-${key}">${this.thresholds[key].value}</span>
                </div>
            `;
            weightHtml += `
                <div class="slider-row">
                    <label title="${tip}">${escapeHtml(m.label)}</label>
                    <input type="range" data-key="${key}" class="weight-slider"
                           min="${ws.min}" max="${ws.max}" step="${ws.step}"
                           value="${this.weights[key]}">
                    <span class="slider-value" id="wv-${key}">${this.weights[key]}</span>
                </div>
            `;
        }

        thresholdContainer.innerHTML = thresholdHtml;
        weightContainer.innerHTML = weightHtml;
    }

    _updateScoreNeed() {
        const el = this.el.querySelector('#score-need');
        if (el) el.textContent = `need ≥ ${this.thresholdScore} of max ${this.maxPossibleScore()} (sum of weights)`;
    }

    _bindEvents() {
        this.el.querySelector('#run-analysis').addEventListener('click', () => this.runAnalysis());
        this.el.querySelector('#reset-analysis').addEventListener('click', () => {
            this.resetDefaults();
            this.render();
            this._onParamsChanged();
        });
        this.el.querySelector('#export-analysis').addEventListener('click', () => this._toggleExport());

        this.el.querySelector('#threshold-score').addEventListener('input', (e) => {
            this.thresholdScore = parseFloat(e.target.value);
            this.el.querySelector('#threshold-score-val').textContent = this.thresholdScore;
            this._onParamsChanged();
        });

        this.el.querySelectorAll('.threshold-slider').forEach(slider => {
            slider.addEventListener('input', (e) => {
                const key = e.target.dataset.key;
                this.thresholds[key].value = parseFloat(e.target.value);
                this.el.querySelector(`#tv-${key}`).textContent = e.target.value;
                this._onParamsChanged();
            });
        });

        this.el.querySelectorAll('.weight-slider').forEach(slider => {
            slider.addEventListener('input', (e) => {
                const key = e.target.dataset.key;
                this.weights[key] = parseFloat(e.target.value);
                this.el.querySelector(`#wv-${key}`).textContent = e.target.value;
                this._onParamsChanged();
            });
        });
    }

    _onParamsChanged() {
        this._updateScoreNeed();
        const panel = this.el.querySelector('#export-panel');
        if (panel && !panel.hidden) this._renderExport();
        if (!this.hasData) {
            this._setStatus('Click Run Analysis to load DNS logs');
            return;
        }
        clearTimeout(this._debounceTimer);
        this._debounceTimer = setTimeout(() => this.rescore(), 300);
    }

    _requestBody() {
        return JSON.stringify({
            thresholds: this.thresholds,
            weights: this.weights,
            threshold_score: this.thresholdScore,
        });
    }

    async runAnalysis() {
        this.loading = true;
        const seq = ++this._requestSeq;
        this._setStatus('Converting logs and analyzing...');
        try {
            const resp = await fetch('/api/analysis/run', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: this._requestBody(),
            });
            const data = await resp.json();
            if (seq !== this._requestSeq) return;
            if (data.error) {
                this._setStatus(`Error: ${data.error}`);
                return;
            }
            this.results = data;
            this.hasData = true;
            this._setStatus(`Analyzed ${data.total_domains_analyzed} domains: ${data.results.length} SLDs listed`);
            this._renderResults();
        } catch (e) {
            this._setStatus(`Error: ${e.message}`);
        } finally {
            this.loading = false;
        }
    }

    async rescore() {
        // Responses can arrive out of order; only the latest request may render.
        const seq = ++this._requestSeq;
        try {
            const resp = await fetch('/api/analysis/score', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: this._requestBody(),
            });
            const data = await resp.json();
            if (seq !== this._requestSeq) return;
            if (data.error) {
                this._setStatus(`Run Analysis first: ${data.error}`);
                return;
            }
            this.results = data;
            this._renderResults();
            this._setStatus(`${data.results.length} SLDs listed (score threshold: ${this.thresholdScore})`);
        } catch (e) {
            this._setStatus(`Rescore error: ${e.message}`);
        }
    }

    _setStatus(msg) {
        const el = this.el.querySelector('#analysis-status');
        if (el) el.textContent = msg;
    }

    _toggleExport() {
        const panel = this.el.querySelector('#export-panel');
        panel.hidden = !panel.hidden;
        if (!panel.hidden) this._renderExport();
    }

    _exportCommand() {
        const args = ['python3 /analysis.py'];
        if (this.thresholdScore !== this.config.threshold_score) {
            args.push(`--threshold-score ${this.thresholdScore}`);
        }
        for (const [key, m] of Object.entries(this.metrics)) {
            const flag = key.replace(/_/g, '-');
            if (this.thresholds[key].value !== m.threshold) args.push(`--${flag}-threshold ${this.thresholds[key].value}`);
            if (this.weights[key] !== m.weight) args.push(`--${flag}-weight ${this.weights[key]}`);
        }
        return args.join(' \\\n    ');
    }

    _exportYaml() {
        // Same layout as analysis_config.yaml; strings are JSON-quoted, which is valid YAML.
        const lines = [
            'log_file: /var/log/dnslog.txt',
            `threshold_score: ${this.thresholdScore}`,
            'metrics:',
        ];
        for (const [key, m] of Object.entries(this.metrics)) {
            lines.push(
                `  ${key}:`,
                `    label: ${JSON.stringify(m.label)}`,
                `    description: ${JSON.stringify(m.description)}`,
                `    threshold: ${this.thresholds[key].value}`,
                `    direction: ${m.direction}`,
                `    weight: ${this.weights[key]}`,
            );
        }
        return lines.join('\n') + '\n';
    }

    _renderExport() {
        const panel = this.el.querySelector('#export-panel');
        const cmd = this._exportCommand();
        const yaml = this._exportYaml();
        panel.innerHTML = `
            <p>Run the same analysis in the <code>dns_internal</code> terminal:</p>
            <div class="export-block">
                <pre id="export-cmd">${escapeHtml(cmd)}</pre>
                <button class="btn-secondary" data-copy="export-cmd">Copy</button>
            </div>
            <p>Or save these settings as a file, for example <code>/tmp/tuned.yaml</code>, and run <code>python3 /analysis.py --config /tmp/tuned.yaml</code>:</p>
            <div class="export-block">
                <pre id="export-yaml">${escapeHtml(yaml)}</pre>
                <button class="btn-secondary" data-copy="export-yaml">Copy</button>
            </div>
        `;
        panel.querySelectorAll('[data-copy]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const text = panel.querySelector(`#${btn.dataset.copy}`).textContent;
                try {
                    await navigator.clipboard.writeText(text);
                    btn.textContent = 'Copied';
                } catch {
                    btn.textContent = 'Select and copy';
                }
                setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
            });
        });
    }

    _renderResults() {
        const container = this.el.querySelector('#analysis-results');
        if (!this.results || !this.results.results) {
            container.innerHTML = '<p style="color:var(--text-muted);font-size:13px;">No results yet. Click "Run Analysis".</p>';
            return;
        }

        const rows = this.results.results;
        if (rows.length === 0) {
            container.innerHTML = '<p style="color:var(--success);font-size:13px;padding:12px;">No domains flagged at the current threshold.</p>';
            return;
        }

        let html = `
            <table class="results-table">
                <thead>
                    <tr>
                        <th title="Average score over all FQDNs of the SLD">Avg score</th>
                        <th>Domain (SLD)</th>
                        <th title="Highest FQDN score: at least one FQDN reached the threshold">Max FQDN score</th>
                        <th>Flagged</th>
                        <th>Total FQDNs</th>
                        <th title="Average weight each metric added per FQDN; these add up to the average score">Key indicators</th>
                    </tr>
                </thead>
                <tbody>
        `;

        for (const row of rows) {
            const isC2 = row.sld.includes('commandcontrol');
            const scoreClass = row.score >= this.thresholdScore ? 'high'
                : row.score >= this.thresholdScore / 2 ? 'medium' : 'low';
            const indicators = Object.entries(row.contributions || {})
                .slice(0, 4)
                .map(([k, v]) => `${k.replace(/_/g, ' ')} +${v}`)
                .join(', ');

            html += `
                <tr class="${isC2 ? 'flagged' : ''}">
                    <td><span class="score-badge ${scoreClass}">${row.score}</span></td>
                    <td>${escapeHtml(row.sld)}</td>
                    <td>${row.max_fqdn_score}</td>
                    <td>${row.flagged_count}</td>
                    <td>${row.total_fqdns}</td>
                    <td style="font-size:11px;color:var(--text-muted)">${indicators || '-'}</td>
                </tr>
            `;
        }

        html += '</tbody></table>';
        container.innerHTML = html;
    }
}

window.AnalysisDashboard = AnalysisDashboard;
