/**
 * HC-LEP // Spatial Telemetry & Cryptographic Research Workbench
 * Modular ES6+ Frontend Engine:
 *  - HTML5 Canvas 2D Radar & Phase-Space Chaos Plotter
 *  - AES-128 Ciphertext State Matrix & Shannon Entropy Analyzer
 *  - Real-time Statistical Engine, Chart.js Visualizations & CSV/JSON Export
 *  - Live Hardware Bridge (/data) + Built-in Deterministic Lab Simulator
 */

'use strict';

(() => {
    // =========================================================================
    // CONFIGURATION & CENTRAL STATE
    // =========================================================================
    const MAX_CAPTURE_RECORDS = 500;
    const PING_DECAY_MS = 3200;

    const state = {
        sourceMode: 'live',          // 'live' | 'sim'
        activeView: 'radar',         // 'radar' | 'crypto' | 'telemetry'
        theme: 'dark',               // 'dark' | 'light' | 'phosphor'
        isPaused: false,
        isSyncing: false,
        scanIntervalMs: 200,
        maxRangeCm: 200,
        alertThresholdCm: 50,
        sweepMode: '360',            // '360' | '180'
        persistCloud: true,
        audioAlert: false,

        currentAngle: 0,
        lastServerTs: 0,
        lastPingTime: Date.now(),

        pings: [],                   // Fading pings for radar sweep
        pointCloud: [],              // Persistent spatial map points
        records: [],                 // Captured telemetry packets
        filterQuery: '',

        // Simulator internal state
        simAngle: 0,
        simDir: 1,
        simSeed: 123456789,
        simTick: 0,

        // Mouse hover state on radar canvas
        hoverPos: null
    };

    // =========================================================================
    // CRYPTOGRAPHIC & HYPERCHAOS MATH HELPERS
    // =========================================================================
    class HyperChaosLCG {
        constructor(seed = 123456789) {
            this.state = seed >>> 0;
        }

        iterate() {
            // Mirrors server.py: (state * 1664525 + 1013904223) & 0xFFFFFFFF
            this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
            return this.state / 4294967296.0;
        }

        getKeyByte() {
            return (this.state >>> 24) & 0xFF;
        }
    }

    function computeByteMetrics(hexStr) {
        const clean = (hexStr || '').replace(/[^0-9a-fA-F]/g, '');
        if (clean.length < 2) {
            return { bytes: [], shannon: 0, onesRatio: 0, hamming: 0 };
        }

        const bytes = [];
        for (let i = 0; i < clean.length - 1 && bytes.length < 16; i += 2) {
            bytes.push(parseInt(clean.slice(i, i + 2), 16));
        }

        // Shannon entropy over byte values in the block (0 - 4 bits/byte max for 16 bytes)
        const freq = new Map();
        let totalOnes = 0;
        for (const b of bytes) {
            freq.set(b, (freq.get(b) || 0) + 1);
            let v = b;
            while (v) {
                totalOnes += v & 1;
                v >>= 1;
            }
        }

        let shannon = 0;
        for (const count of freq.values()) {
            const p = count / bytes.length;
            shannon -= p * Math.log2(p);
        }

        const totalBits = bytes.length * 8;
        return {
            bytes,
            shannon,
            onesRatio: totalBits ? (totalOnes / totalBits) * 100 : 0,
            hamming: totalOnes
        };
    }

    // =========================================================================
    // AUDIO PROXIMITY ALERT (Web Audio API)
    // =========================================================================
    let audioCtx = null;
    let lastBeepAt = 0;

    function triggerProximityBeep(distanceCm) {
        if (!state.audioAlert || distanceCm <= 0 || distanceCm >= state.alertThresholdCm) return;
        const now = Date.now();
        if (now - lastBeepAt < 650) return;
        lastBeepAt = now;

        try {
            if (!audioCtx) {
                const Ctx = window.AudioContext || window.webkitAudioContext;
                if (!Ctx) return;
                audioCtx = new Ctx();
            }
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.value = Math.max(440, 1200 - distanceCm * 12);
            gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.12);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start();
            osc.stop(audioCtx.currentTime + 0.12);
        } catch (_) {
            // AudioContext blocked prior to user interaction
        }
    }

    // =========================================================================
    // DOM REFERENCES
    // =========================================================================
    const el = {
        clock: document.getElementById('sys-clock'),
        statusChip: document.getElementById('status-chip'),
        statusText: document.getElementById('status-text'),
        breadthVal: document.getElementById('breadth-val'),
        lengthVal: document.getElementById('length-val'),
        rawPolar: document.getElementById('raw-polar'),
        entropyVal: document.getElementById('entropy-val'),
        entropyBar: document.getElementById('entropy-bar'),
        hexDisplay: document.getElementById('hex-display'),
        plainDisplay: document.getElementById('plain-display'),
        scanBar: document.getElementById('scan-bar'),
        logBox: document.getElementById('log-box'),
        latReadout: document.getElementById('lat-readout'),
        hoverReadout: document.getElementById('radar-hover-readout'),
        radarModeBadge: document.getElementById('radar-mode-badge'),

        // Pipeline pills
        pillSense: document.getElementById('pill-sense'),
        pillEncrypt: document.getElementById('pill-encrypt'),
        pillTransmit: document.getElementById('pill-transmit'),
        pillDecrypt: document.getElementById('pill-decrypt'),
        pillPlot: document.getElementById('pill-plot'),
        dataPacket: document.getElementById('data-packet'),

        // Crypto Inspector
        aesMatrix: document.getElementById('aes-matrix-grid'),
        kpiShannon: document.getElementById('kpi-shannon'),
        kpiHamming: document.getElementById('kpi-hamming'),
        kpiKeyByte: document.getElementById('kpi-key-byte'),
        kpiPackets: document.getElementById('kpi-packets'),
        chaosSeedInput: document.getElementById('chaos-seed-input'),
        chaosIterInput: document.getElementById('chaos-iter-input'),
        chaosOutputSummary: document.getElementById('chaos-output-summary'),

        // Telemetry Analytics
        statMean: document.getElementById('stat-mean'),
        statStd: document.getElementById('stat-std'),
        statMinMax: document.getElementById('stat-minmax'),
        statAvgLat: document.getElementById('stat-avglat'),
        captureBody: document.getElementById('capture-table-body'),
        captureCountBadge: document.getElementById('capture-count-badge'),
        filterInput: document.getElementById('capture-filter-input'),
        pauseBtn: document.getElementById('btn-pause-capture'),

        // Toolbox controls
        toolbox: document.getElementById('toolbox-panel'),
        freqVal: document.getElementById('freq-val'),
        rangeVal: document.getElementById('range-val'),
        alertVal: document.getElementById('alert-val'),
        cloudToggleBtn: document.getElementById('btn-toggle-cloud'),
        sweepToggleBtn: document.getElementById('btn-toggle-sweep'),
        audioToggleBtn: document.getElementById('btn-toggle-audio')
    };

    // =========================================================================
    // CHART.JS INITIALIZATION (Graceful Offline Fallback)
    // =========================================================================
    let trendChart = null;
    let histogramChart = null;
    let latencyChart = null;

    function initCharts() {
        if (typeof Chart === 'undefined') {
            addLog('Chart.js CDN unavailable; numeric telemetry remains active.', 'warn');
            return;
        }

        const trendCtx = document.getElementById('trendChart')?.getContext('2d');
        if (trendCtx) {
            trendChart = new Chart(trendCtx, {
                type: 'line',
                data: {
                    labels: Array(35).fill(''),
                    datasets: [{
                        label: 'Distance (cm)',
                        data: Array(35).fill(0),
                        borderColor: '#3b82f6',
                        borderWidth: 2,
                        pointRadius: 0,
                        tension: 0.35,
                        fill: { target: 'origin', above: 'rgba(59, 130, 246, 0.08)' }
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    plugins: { legend: { display: false } },
                    scales: {
                        x: { display: false },
                        y: {
                            beginAtZero: true,
                            grid: { color: 'rgba(148, 163, 184, 0.08)' },
                            ticks: { color: '#7c8ba1', font: { size: 9, family: 'JetBrains Mono' } }
                        }
                    }
                }
            });
        }

        const histCtx = document.getElementById('histogramChart')?.getContext('2d');
        if (histCtx) {
            histogramChart = new Chart(histCtx, {
                type: 'bar',
                data: {
                    labels: ['0-50', '50-100', '100-150', '150-200', '200+'],
                    datasets: [{
                        label: 'Target Hits',
                        data: [0, 0, 0, 0, 0],
                        backgroundColor: [
                            'rgba(239, 68, 68, 0.7)',
                            'rgba(245, 158, 11, 0.7)',
                            'rgba(59, 130, 246, 0.7)',
                            'rgba(139, 92, 246, 0.7)',
                            'rgba(16, 185, 129, 0.7)'
                        ],
                        borderRadius: 6
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                    scales: {
                        x: { ticks: { color: '#7c8ba1', font: { size: 10, family: 'JetBrains Mono' } } },
                        y: {
                            beginAtZero: true,
                            grid: { color: 'rgba(148, 163, 184, 0.08)' },
                            ticks: { color: '#7c8ba1', font: { size: 10, family: 'JetBrains Mono' } }
                        }
                    }
                }
            });
        }

        const latCtx = document.getElementById('latencyChart')?.getContext('2d');
        if (latCtx) {
            latencyChart = new Chart(latCtx, {
                type: 'line',
                data: {
                    labels: Array(30).fill(''),
                    datasets: [
                        {
                            label: 'RTT Latency (ms)',
                            data: Array(30).fill(0),
                            borderColor: '#06b6d4',
                            borderWidth: 2,
                            pointRadius: 0,
                            tension: 0.3
                        },
                        {
                            label: 'Distance (cm)',
                            data: Array(30).fill(0),
                            borderColor: '#8b5cf6',
                            borderWidth: 1.5,
                            pointRadius: 0,
                            tension: 0.3
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    plugins: {
                        legend: {
                            labels: { color: '#94a3b8', font: { size: 10, family: 'JetBrains Mono' } }
                        }
                    },
                    scales: {
                        x: { display: false },
                        y: {
                            beginAtZero: true,
                            grid: { color: 'rgba(148, 163, 184, 0.08)' },
                            ticks: { color: '#7c8ba1', font: { size: 9, family: 'JetBrains Mono' } }
                        }
                    }
                }
            });
        }
    }

    // =========================================================================
    // HTML5 CANVAS 2D RADAR ENGINE
    // =========================================================================
    const radarCanvas = document.getElementById('radarCanvas');
    const radarCtx = radarCanvas?.getContext('2d');
    let rWidth = 0;
    let rHeight = 0;
    let rCenterX = 0;
    let rCenterY = 0;
    let rRadius = 0;

    function resizeRadarCanvas() {
        if (!radarCanvas) return;
        const parent = radarCanvas.parentElement;
        rWidth = radarCanvas.width = parent.clientWidth;
        rHeight = radarCanvas.height = parent.clientHeight;
        rCenterX = rWidth / 2;
        rCenterY = state.sweepMode === '180' ? rHeight * 0.84 : rHeight / 2;
        const maxRad = state.sweepMode === '180'
            ? Math.min(rWidth / 2.2, rHeight * 0.72)
            : Math.min(rWidth, rHeight) / 2.28;
        rRadius = Math.max(80, maxRad);
    }

    function renderRadar() {
        if (!radarCtx) return;
        radarCtx.clearRect(0, 0, rWidth, rHeight);

        const styles = getComputedStyle(document.body);
        const gridColor = styles.getPropertyValue('--grid-color').trim() || 'rgba(148,163,184,0.12)';
        const sweepRgb = styles.getPropertyValue('--radar-sweep-rgb').trim() || '59, 130, 246';
        const textMuted = styles.getPropertyValue('--text-muted').trim() || '#7c8ba1';

        const startArc = state.sweepMode === '180' ? Math.PI : 0;
        const endArc = state.sweepMode === '180' ? Math.PI * 2 : Math.PI * 2;

        // Concentric Range Rings
        radarCtx.strokeStyle = gridColor;
        radarCtx.lineWidth = 1;
        radarCtx.font = '10px "JetBrains Mono", monospace';
        radarCtx.fillStyle = textMuted;
        radarCtx.textAlign = 'center';

        const rings = 4;
        for (let i = 1; i <= rings; i++) {
            const rr = (rRadius / rings) * i;
            radarCtx.beginPath();
            radarCtx.arc(rCenterX, rCenterY, rr, startArc, endArc);
            radarCtx.stroke();

            const ringLabel = `${Math.round((state.maxRangeCm / rings) * i)}cm`;
            radarCtx.fillText(ringLabel, rCenterX, rCenterY - rr - 4);
        }

        // Proximity Alert Threshold Ring
        if (state.alertThresholdCm > 0 && state.alertThresholdCm < state.maxRangeCm) {
            const alertR = (state.alertThresholdCm / state.maxRangeCm) * rRadius;
            radarCtx.save();
            radarCtx.setLineDash([4, 4]);
            radarCtx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
            radarCtx.beginPath();
            radarCtx.arc(rCenterX, rCenterY, alertR, startArc, endArc);
            radarCtx.stroke();
            radarCtx.restore();
        }

        // Radial Azimuth Spokes every 30 degrees
        const maxDeg = state.sweepMode === '180' ? 180 : 330;
        for (let deg = 0; deg <= maxDeg; deg += 30) {
            const rad = state.sweepMode === '180'
                ? Math.PI + (deg * Math.PI) / 180
                : (deg * Math.PI) / 180 - Math.PI / 2;

            radarCtx.strokeStyle = gridColor;
            radarCtx.beginPath();
            radarCtx.moveTo(rCenterX, rCenterY);
            radarCtx.lineTo(rCenterX + Math.cos(rad) * rRadius, rCenterY + Math.sin(rad) * rRadius);
            radarCtx.stroke();

            const lx = rCenterX + Math.cos(rad) * (rRadius + 14);
            const ly = rCenterY + Math.sin(rad) * (rRadius + 14) + 3;
            radarCtx.fillStyle = textMuted;
            radarCtx.fillText(`${deg}°`, lx, ly);
        }

        // Sweep Angle Conversion
        const sweepRad = state.sweepMode === '180'
            ? Math.PI + ((state.currentAngle % 181) * Math.PI) / 180
            : (state.currentAngle * Math.PI) / 180 - Math.PI / 2;

        // Conic Sweep Trail
        const trail = radarCtx.createConicGradient(sweepRad, rCenterX, rCenterY);
        trail.addColorStop(0, `rgba(${sweepRgb}, 0.38)`);
        trail.addColorStop(0.12, `rgba(${sweepRgb}, 0)`);
        radarCtx.fillStyle = trail;
        radarCtx.beginPath();
        radarCtx.moveTo(rCenterX, rCenterY);
        radarCtx.arc(rCenterX, rCenterY, rRadius, sweepRad - 0.55, sweepRad);
        radarCtx.closePath();
        radarCtx.fill();

        // Persistent Spatial Point Cloud (if enabled)
        if (state.persistCloud && state.pointCloud.length > 0) {
            for (const pt of state.pointCloud) {
                const ptRad = state.sweepMode === '180'
                    ? Math.PI + ((pt.angle % 181) * Math.PI) / 180
                    : (pt.angle * Math.PI) / 180 - Math.PI / 2;
                const dPx = Math.min(1, pt.dist / state.maxRangeCm) * rRadius;
                const px = rCenterX + Math.cos(ptRad) * dPx;
                const py = rCenterY + Math.sin(ptRad) * dPx;

                radarCtx.fillStyle = pt.dist < state.alertThresholdCm
                    ? 'rgba(239, 68, 68, 0.38)'
                    : `rgba(${sweepRgb}, 0.25)`;
                radarCtx.beginPath();
                radarCtx.arc(px, py, 2.2, 0, Math.PI * 2);
                radarCtx.fill();
            }
        }

        // Active Decaying Pings
        const now = Date.now();
        state.pings = state.pings.filter((p) => now - p.time < PING_DECAY_MS);
        state.pings.sort((a, b) => a.time - b.time);

        state.pings.forEach((p, idx) => {
            const age = (now - p.time) / PING_DECAY_MS;
            const alpha = Math.max(0, 1 - age);
            const pRad = state.sweepMode === '180'
                ? Math.PI + ((p.angle % 181) * Math.PI) / 180
                : (p.angle * Math.PI) / 180 - Math.PI / 2;
            const distPx = Math.min(1, p.dist / state.maxRangeCm) * rRadius;

            const x = rCenterX + Math.cos(pRad) * distPx;
            const y = rCenterY + Math.sin(pRad) * distPx;
            const rgb = p.dist < state.alertThresholdCm ? '239, 68, 68' : sweepRgb;

            radarCtx.shadowBlur = 12 * alpha;
            radarCtx.shadowColor = `rgba(${rgb}, ${alpha})`;
            radarCtx.fillStyle = `rgba(${rgb}, ${alpha})`;
            radarCtx.beginPath();
            radarCtx.arc(x, y, 4.5 * alpha + 1, 0, Math.PI * 2);
            radarCtx.fill();
            radarCtx.shadowBlur = 0;

            if (idx === state.pings.length - 1 && alpha > 0.25) {
                radarCtx.fillStyle = `rgba(${rgb}, 1)`;
                radarCtx.font = 'bold 11px "JetBrains Mono", monospace';
                radarCtx.textAlign = 'left';
                radarCtx.fillText(`${p.dist}cm @ ${p.angle}°`, x + 12, y + 4);

                radarCtx.beginPath();
                radarCtx.strokeStyle = `rgba(${rgb}, 0.85)`;
                radarCtx.lineWidth = 1.5;
                radarCtx.moveTo(x + 3, y);
                radarCtx.lineTo(x + 10, y);
                radarCtx.stroke();
            }
        });

        // Main Sweep Beam
        radarCtx.strokeStyle = `rgb(${sweepRgb})`;
        radarCtx.lineWidth = 2.5;
        radarCtx.shadowBlur = 12;
        radarCtx.shadowColor = `rgb(${sweepRgb})`;
        radarCtx.beginPath();
        radarCtx.moveTo(rCenterX, rCenterY);
        radarCtx.lineTo(rCenterX + Math.cos(sweepRad) * rRadius, rCenterY + Math.sin(sweepRad) * rRadius);
        radarCtx.stroke();
        radarCtx.shadowBlur = 0;

        // Interactive Mouse Hover Crosshair
        if (state.hoverPos) {
            const dx = state.hoverPos.x - rCenterX;
            const dy = state.hoverPos.y - rCenterY;
            const distPx = Math.hypot(dx, dy);
            if (distPx <= rRadius) {
                radarCtx.save();
                radarCtx.setLineDash([3, 3]);
                radarCtx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
                radarCtx.beginPath();
                radarCtx.moveTo(rCenterX, rCenterY);
                radarCtx.lineTo(state.hoverPos.x, state.hoverPos.y);
                radarCtx.stroke();
                radarCtx.restore();
            }
        }

        requestAnimationFrame(renderRadar);
    }

    function setupRadarMouseInspector() {
        if (!radarCanvas) return;
        radarCanvas.addEventListener('mousemove', (ev) => {
            const rect = radarCanvas.getBoundingClientRect();
            const mx = ev.clientX - rect.left;
            const my = ev.clientY - rect.top;
            state.hoverPos = { x: mx, y: my };

            const dx = mx - rCenterX;
            const dy = my - rCenterY;
            const distPx = Math.hypot(dx, dy);
            if (distPx > rRadius) {
                el.hoverReadout.innerText = 'CURSOR: OUT OF RANGE';
                return;
            }

            const cm = ((distPx / rRadius) * state.maxRangeCm).toFixed(1);
            let deg = ((Math.atan2(dy, dx) + Math.PI / 2) * 180) / Math.PI;
            if (deg < 0) deg += 360;
            const rad = (deg * Math.PI) / 180;
            const cx = (parseFloat(cm) * Math.sin(rad)).toFixed(1);
            const cy = (parseFloat(cm) * Math.cos(rad)).toFixed(1);

            el.hoverReadout.innerText = `CURSOR: ${cm}cm @ ${deg.toFixed(0)}° (X:${cx}, Y:${cy})`;
        });

        radarCanvas.addEventListener('mouseleave', () => {
            state.hoverPos = null;
            el.hoverReadout.innerText = 'CURSOR: MOVE OVER RADAR';
        });
    }

    // =========================================================================
    // HYPERCHAOS PHASE-SPACE CANVAS VISUALIZER
    // =========================================================================
    function renderChaosPhaseSpace() {
        const canvas = document.getElementById('chaosCanvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const w = (canvas.width = canvas.parentElement.clientWidth);
        const h = (canvas.height = canvas.parentElement.clientHeight);
        if (w === 0 || h === 0) return;

        const seed = parseInt(el.chaosSeedInput?.value, 10) || 123456789;
        const iters = Math.min(2500, Math.max(50, parseInt(el.chaosIterInput?.value, 10) || 400));

        ctx.clearRect(0, 0, w, h);

        // Grid axes
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.lineWidth = 1;
        for (let g = 1; g < 4; g++) {
            const gx = (w / 4) * g;
            const gy = (h / 4) * g;
            ctx.beginPath();
            ctx.moveTo(gx, 0);
            ctx.lineTo(gx, h);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(0, gy);
            ctx.lineTo(w, gy);
            ctx.stroke();
        }

        const lcg = new HyperChaosLCG(seed);
        let prev = lcg.iterate();
        let mean = 0;

        for (let i = 0; i < iters; i++) {
            const next = lcg.iterate();
            mean += next;
            const px = prev * (w - 24) + 12;
            const py = (1 - next) * (h - 24) + 12;

            const ratio = i / iters;
            ctx.fillStyle = `rgba(${Math.round(59 + ratio * 80)}, ${Math.round(130 + (1 - ratio) * 70)}, 246, 0.78)`;
            ctx.beginPath();
            ctx.arc(px, py, 2, 0, Math.PI * 2);
            ctx.fill();

            prev = next;
        }

        const avg = (mean / iters).toFixed(5);
        const keyHex = lcg.getKeyByte().toString(16).padStart(2, '0').toUpperCase();
        if (el.chaosOutputSummary) {
            el.chaosOutputSummary.innerText =
                `Seed=${seed} | N=${iters} | Mean(X)=${avg} | Derived Key Byte=0x${keyHex}`;
        }
    }

    // =========================================================================
    // AES-128 4x4 BYTE MATRIX & STATISTICAL ENGINE
    // =========================================================================
    function updateCryptoInspector(hexStr, entropyStr, keyIdStr) {
        const metrics = computeByteMetrics(hexStr);

        if (el.aesMatrix) {
            el.aesMatrix.innerHTML = '';
            for (let i = 0; i < 16; i++) {
                const cell = document.createElement('div');
                cell.className = 'aes-cell';
                const byteVal = metrics.bytes[i];
                if (byteVal !== undefined) {
                    const hex = byteVal.toString(16).padStart(2, '0').toUpperCase();
                    const bin = byteVal.toString(2).padStart(8, '0');
                    cell.innerHTML = `<div class="aes-byte">${hex}</div><div class="aes-bin">${bin}</div>`;
                } else {
                    cell.innerHTML = `<div class="aes-byte">--</div><div class="aes-bin">00000000</div>`;
                }
                el.aesMatrix.appendChild(cell);
            }
        }

        if (el.kpiShannon) el.kpiShannon.innerText = `${metrics.shannon.toFixed(3)} bits`;
        if (el.kpiHamming) el.kpiHamming.innerText = `${metrics.hamming} / ${metrics.bytes.length * 8 || 128}`;
        if (el.kpiKeyByte) el.kpiKeyByte.innerText = keyIdStr || entropyStr || '---';
        if (el.kpiPackets) el.kpiPackets.innerText = String(state.records.length);
    }

    function updateTelemetryStatistics() {
        const n = state.records.length;
        if (el.captureCountBadge) el.captureCountBadge.innerText = `${n} PACKETS`;

        if (n === 0) return;

        let sum = 0;
        let min = Infinity;
        let max = -Infinity;
        let latSum = 0;
        const bins = [0, 0, 0, 0, 0];

        for (const r of state.records) {
            sum += r.distance;
            if (r.distance < min) min = r.distance;
            if (r.distance > max) max = r.distance;
            latSum += r.latencyMs;

            if (r.distance < 50) bins[0]++;
            else if (r.distance < 100) bins[1]++;
            else if (r.distance < 150) bins[2]++;
            else if (r.distance < 200) bins[3]++;
            else bins[4]++;
        }

        const mean = sum / n;
        let sqDiff = 0;
        for (const r of state.records) {
            sqDiff += (r.distance - mean) ** 2;
        }
        const stdDev = Math.sqrt(sqDiff / n);

        if (el.statMean) el.statMean.innerText = `${mean.toFixed(1)} cm`;
        if (el.statStd) el.statStd.innerText = `±${stdDev.toFixed(1)} cm`;
        if (el.statMinMax) el.statMinMax.innerText = `${min} / ${max} cm`;
        if (el.statAvgLat) el.statAvgLat.innerText = `${(latSum / n).toFixed(1)} ms`;

        if (histogramChart) {
            histogramChart.data.datasets[0].data = bins;
            histogramChart.update('none');
        }
    }

    function renderCaptureTable() {
        if (!el.captureBody) return;
        const q = state.filterQuery.trim().toLowerCase();
        const filtered = q
            ? state.records.filter((r) =>
                r.timeLabel.toLowerCase().includes(q) ||
                String(r.distance).includes(q) ||
                String(r.angle).includes(q) ||
                r.encrypted.toLowerCase().includes(q) ||
                r.status.toLowerCase().includes(q)
            )
            : state.records;

        const slice = filtered.slice(-80).reverse();
        el.captureBody.innerHTML = '';

        for (const r of slice) {
            const tr = document.createElement('tr');
            const cls = r.status === 'ALERT' ? 'tag-alert' : 'tag-ok';
            tr.innerHTML = `
                <td>${r.id}</td>
                <td>${r.timeLabel}</td>
                <td>${r.source.toUpperCase()}</td>
                <td>${r.angle}°</td>
                <td>${r.distance} cm</td>
                <td>(${r.x}, ${r.y})</td>
                <td>${r.encrypted.slice(0, 16)}…</td>
                <td>${r.entropy}</td>
                <td>${r.latencyMs} ms</td>
                <td class="${cls}">${r.status}</td>
            `;
            el.captureBody.appendChild(tr);
        }
    }

    // =========================================================================
    // PIPELINE ANIMATION & PACKET INGESTION
    // =========================================================================
    function triggerPipelinePulse(data) {
        if (el.pillSense) el.pillSense.innerText = `${data.distance} cm`;
        if (el.pillEncrypt) el.pillEncrypt.innerText = `AES:${(data.encrypted || '').slice(0, 8)}`;
        if (el.pillTransmit) el.pillTransmit.innerText = state.sourceMode === 'sim' ? 'SIM-BUS' : 'LINK OK';
        if (el.pillDecrypt) el.pillDecrypt.innerText = `KEY:${(data.key_id || 'LCG').slice(0, 8)}`;
        if (el.pillPlot) el.pillPlot.innerText = `${data.angle}°`;

        if (el.dataPacket) {
            el.dataPacket.style.transition = 'none';
            el.dataPacket.style.left = '6%';
            el.dataPacket.style.opacity = '1';
            requestAnimationFrame(() => {
                el.dataPacket.style.transition = 'left 0.36s cubic-bezier(0.4, 0, 0.2, 1)';
                el.dataPacket.style.left = '93%';
                setTimeout(() => { el.dataPacket.style.opacity = '0'; }, 380);
            });
        }

        if (el.scanBar) {
            el.scanBar.classList.remove('sweep');
            void el.scanBar.offsetWidth;
            el.scanBar.classList.add('sweep');
        }
    }

    function ingestPacket(payload, latencyMs, source) {
        if (state.isPaused) return;

        const angle = parseInt(payload.angle, 10) || 0;
        const distance = parseInt(payload.distance, 10) || 0;
        const encrypted = payload.encrypted || '00000000000000000000000000000000';
        const entropy = payload.entropy || '0.000000';
        const keyId = payload.key_id || 'N/A';

        state.currentAngle = angle;
        state.pings.push({ angle, dist: distance, time: Date.now() });

        // Point cloud ring buffer (max 360 points)
        state.pointCloud.push({ angle, dist: distance });
        if (state.pointCloud.length > 360) state.pointCloud.shift();

        const rad = (angle * Math.PI) / 180;
        const x = (distance * Math.sin(rad)).toFixed(1);
        const y = (distance * Math.cos(rad)).toFixed(1);

        if (el.breadthVal) el.breadthVal.innerText = x;
        if (el.lengthVal) el.lengthVal.innerText = y;
        if (el.rawPolar) el.rawPolar.innerText = `${distance}cm / ${angle}°`;

        if (el.hexDisplay) el.hexDisplay.innerText = encrypted;
        if (el.plainDisplay) el.plainDisplay.innerText = `D:${distance}cm | A:${angle}°`;

        const entropyFloat = Math.min(1, Math.max(0, parseFloat(entropy) || 0));
        if (el.entropyVal) el.entropyVal.innerText = entropy;
        if (el.entropyBar) el.entropyBar.style.width = `${(entropyFloat * 100).toFixed(1)}%`;

        triggerPipelinePulse({ distance, angle, encrypted, key_id: keyId });
        triggerProximityBeep(distance);

        // Update charts
        if (trendChart) {
            trendChart.data.datasets[0].data.push(distance);
            trendChart.data.datasets[0].data.shift();
            trendChart.update('none');
        }
        if (latencyChart) {
            latencyChart.data.datasets[0].data.push(latencyMs);
            latencyChart.data.datasets[0].data.shift();
            latencyChart.data.datasets[1].data.push(distance);
            latencyChart.data.datasets[1].data.shift();
            latencyChart.update('none');
        }

        // Record packet in telemetry buffer
        const status = distance < state.alertThresholdCm ? 'ALERT' : 'NOMINAL';
        state.records.push({
            id: (state.records[state.records.length - 1]?.id || 0) + 1,
            timestamp: Date.now(),
            timeLabel: new Date().toLocaleTimeString('en-GB'),
            source,
            angle,
            distance,
            x,
            y,
            encrypted,
            entropy,
            keyId,
            latencyMs,
            status
        });
        if (state.records.length > MAX_CAPTURE_RECORDS) state.records.shift();

        updateCryptoInspector(encrypted, entropy, keyId);
        updateTelemetryStatistics();
        if (state.activeView === 'telemetry') {
            renderCaptureTable();
        }

        if (status === 'ALERT') {
            addLog(`PROXIMITY ALERT: ${distance}cm @ ${angle}°`, 'alert');
        }
    }

    // =========================================================================
    // LIVE HARDWARE POLLING & LAB SIMULATOR
    // =========================================================================
    function generateSimulatedPacket() {
        state.simTick++;
        const maxDeg = state.sweepMode === '180' ? 180 : 356;
        state.simAngle += state.simDir * 6;
        if (state.simAngle >= maxDeg) {
            state.simAngle = maxDeg;
            state.simDir = state.sweepMode === '180' ? -1 : 1;
            if (state.sweepMode === '360') state.simAngle = 0;
        } else if (state.simAngle <= 0) {
            state.simAngle = 0;
            state.simDir = 1;
        }

        // Virtual room + two moving obstacles
        const aRad = (state.simAngle * Math.PI) / 180;
        let dist = 145 + Math.sin(aRad * 3) * 28 + (Math.random() * 6 - 3);
        const target1Angle = (state.simTick * 2) % 360;
        if (Math.abs(((state.simAngle - target1Angle + 540) % 360) - 180) < 12) {
            dist = 34 + Math.sin(state.simTick * 0.2) * 8;
        } else if (state.simAngle >= 110 && state.simAngle <= 135) {
            dist = 78 + (Math.random() * 4 - 2);
        }
        dist = Math.max(12, Math.min(state.maxRangeCm, Math.round(dist)));

        // Advance LCG to match server-side chaos entropy
        const lcg = new HyperChaosLCG(state.simSeed);
        const entropyVal = lcg.iterate();
        state.simSeed = lcg.state;

        // Deterministic 16-byte simulated AES ciphertext block
        let hex = '';
        for (let i = 0; i < 16; i++) {
            const b = ((lcg.iterate() * 256) ^ (dist + i * 17 + state.simAngle)) & 0xFF;
            hex += b.toString(16).padStart(2, '0').toUpperCase();
        }

        return {
            distance: String(dist),
            angle: String(state.simAngle),
            encrypted: hex,
            key_id: `${lcg.getKeyByte().toString(16).padStart(2, '0').repeat(4)}...`,
            entropy: entropyVal.toFixed(6),
            timestamp: Date.now() / 1000
        };
    }

    async function syncLoop() {
        if (state.sourceMode === 'sim') {
            const simLatency = Math.round(4 + Math.random() * 6);
            if (el.latReadout) el.latReadout.innerText = `LATENCY: ${simLatency}ms (SIM)`;
            setStatusChip('SIMULATOR ACTIVE', 'is-sim');
            ingestPacket(generateSimulatedPacket(), simLatency, 'sim');
            return;
        }

        if (state.isSyncing) return;
        state.isSyncing = true;
        try {
            const t0 = performance.now();
            const res = await fetch(`/data?_t=${Date.now()}`, { cache: 'no-store' });
            const data = await res.json();
            const lat = Math.max(1, Math.round(performance.now() - t0));
            state.isSyncing = false;

            if (el.latReadout) el.latReadout.innerText = `LATENCY: ${lat}ms`;

            if (data.timestamp && data.timestamp > state.lastServerTs) {
                state.lastServerTs = data.timestamp;
                state.lastPingTime = Date.now();
                setStatusChip('LINK ACTIVE', 'is-active');
                ingestPacket(data, lat, 'esp32');
            } else if (Date.now() - state.lastPingTime > 5000) {
                setStatusChip('LINK TIMEOUT', 'is-timeout');
            }
        } catch (_) {
            state.isSyncing = false;
            setStatusChip('SERVER OFFLINE', 'is-timeout');
        }
    }

    function setStatusChip(label, modeClass) {
        if (!el.statusChip || !el.statusText) return;
        el.statusChip.classList.remove('is-active', 'is-timeout', 'is-sim');
        el.statusChip.classList.add(modeClass);
        el.statusText.innerText = label;
    }

    // =========================================================================
    // LOGGING, GALLERY, EXPORT & VIEW MANAGEMENT
    // =========================================================================
    function addLog(msg, level = '') {
        if (!el.logBox) return;
        const entry = document.createElement('div');
        entry.className = `log-entry ${level}`;
        const ts = new Date().toLocaleTimeString('en-GB');
        entry.innerHTML = `<span style="color:var(--text-muted)">[${ts}]</span> ${msg}`;
        el.logBox.insertBefore(entry, el.logBox.firstChild);
        while (el.logBox.children.length > 40) {
            el.logBox.removeChild(el.logBox.lastChild);
        }
    }

    function switchView(viewId) {
        state.activeView = viewId;
        document.querySelectorAll('.nav-tab').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === viewId);
        });
        document.querySelectorAll('.view-panel').forEach((panel) => {
            panel.classList.toggle('active', panel.id === `view-${viewId}`);
        });

        if (viewId === 'radar') {
            setTimeout(resizeRadarCanvas, 30);
        } else if (viewId === 'crypto') {
            setTimeout(renderChaosPhaseSpace, 30);
        } else if (viewId === 'telemetry') {
            renderCaptureTable();
        }
    }

    function setTheme(themeName) {
        state.theme = themeName;
        document.body.classList.remove('theme-light', 'theme-phosphor');
        if (themeName === 'light') document.body.classList.add('theme-light');
        if (themeName === 'phosphor') document.body.classList.add('theme-phosphor');

        document.querySelectorAll('[data-theme-btn]').forEach((b) => {
            b.classList.toggle('active', b.dataset.themeBtn === themeName);
        });
    }

    function setSourceMode(mode) {
        state.sourceMode = mode;
        document.querySelectorAll('.source-btn').forEach((b) => {
            b.classList.toggle('active', b.dataset.source === mode);
        });
        if (mode === 'sim') {
            addLog('Switched to Lab Hardware Simulator mode.', 'ok');
        } else {
            state.lastPingTime = Date.now();
            addLog('Switched to Live ESP32 /data bridge.', 'ok');
        }
    }

    function downloadBlob(content, filename, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function exportCSV() {
        if (state.records.length === 0) {
            addLog('No captured packets to export yet.', 'warn');
            return;
        }
        const headers = ['id', 'timestamp_iso', 'source', 'angle_deg', 'distance_cm', 'x_cm', 'y_cm', 'ciphertext_hex', 'entropy', 'latency_ms', 'status'];
        const rows = state.records.map((r) => [
            r.id,
            new Date(r.timestamp).toISOString(),
            r.source,
            r.angle,
            r.distance,
            r.x,
            r.y,
            r.encrypted,
            r.entropy,
            r.latencyMs,
            r.status
        ].join(','));
        downloadBlob([headers.join(','), ...rows].join('\n'), `hc-lep-capture-${Date.now()}.csv`, 'text/csv;charset=utf-8;');
        addLog(`Exported ${state.records.length} packets to CSV.`, 'ok');
    }

    function exportJSON() {
        if (state.records.length === 0) {
            addLog('No captured packets to export yet.', 'warn');
            return;
        }
        const payload = {
            exportedAt: new Date().toISOString(),
            maxRangeCm: state.maxRangeCm,
            alertThresholdCm: state.alertThresholdCm,
            totalRecords: state.records.length,
            records: state.records
        };
        downloadBlob(JSON.stringify(payload, null, 2), `hc-lep-session-${Date.now()}.json`, 'application/json');
        addLog(`Exported ${state.records.length} packets to JSON.`, 'ok');
    }

    function exportRadarPNG() {
        if (!radarCanvas) return;
        const a = document.createElement('a');
        a.href = radarCanvas.toDataURL('image/png');
        a.download = `hc-lep-radar-snapshot-${Date.now()}.png`;
        a.click();
        addLog('Saved high-res radar PNG snapshot.', 'ok');
    }

    // Resource Gallery
    const galleryData = [
        { id: 'arch', title: 'System Architecture', file: 'architecture.png', desc: 'End-to-end data pipeline from ESP32 physical sensor to Flask cloud processing.' },
        { id: 'circuit', title: 'Circuit Diagram', file: 'circuit.png', desc: 'Hardware schematic for the HC-SR04 ultrasonic sensor, servo, OLED, and ESP32.' },
        { id: 'flow', title: 'Data Flow Engine', file: 'flow.png', desc: 'AES-128 encryption layers paired with HyperChaos entropy key derivation.' },
        { id: 'demo1', title: 'Field Demo: Proximity', file: 'demo1.jpg', desc: 'Real-world proximity sensing setup in an experimental environment.' },
        { id: 'demo2', title: 'Field Demo: Radar', file: 'demo2.jpg', desc: 'Snapshot of the tactical radar mapping an enclosed room.' },
        { id: 'demo3', title: 'Hardware Profile', file: 'demo3.jpg', desc: 'Close-up of the privacy-first sensing hardware node.' },
        { id: 'logo', title: 'Brand Identity', file: 'logo.png', desc: 'Official HC-LEP Enterprise Sensing Platform emblem.' }
    ];

    function toggleGallery(show) {
        const modal = document.getElementById('gallery-modal');
        if (!modal) return;
        modal.classList.toggle('active', show);
        const root = document.getElementById('gallery-list-root');
        if (show && root && root.children.length === 0) {
            galleryData.forEach((item) => {
                const div = document.createElement('div');
                div.className = 'gallery-item';
                div.innerHTML = `<span>🖼️</span> <span>${item.title}</span>`;
                div.onclick = () => selectGalleryItem(item, div);
                root.appendChild(div);
            });
            root.children[0]?.click();
        }
    }

    function selectGalleryItem(item, node) {
        document.querySelectorAll('.gallery-item').forEach((n) => n.classList.remove('active'));
        node.classList.add('active');
        document.getElementById('gallery-img-view').src = `/static/${item.file}`;
        document.getElementById('gallery-img-title').innerText = item.title;
        document.getElementById('gallery-img-desc').innerText = item.desc;
        const dl = document.getElementById('gallery-download');
        dl.href = `/static/${item.file}`;
        dl.download = item.file;
    }

    // =========================================================================
    // EVENT BINDING & BOOTSTRAP
    // =========================================================================
    let syncTimerId = null;

    function restartSyncTimer() {
        if (syncTimerId) clearInterval(syncTimerId);
        syncTimerId = setInterval(syncLoop, state.scanIntervalMs);
    }

    function initAmbientParticles() {
        const track = document.getElementById('ambient-track');
        if (!track) return;
        for (let i = 0; i < 12; i++) {
            const p = document.createElement('div');
            p.className = 'ambient-particle';
            p.style.left = `${Math.random() * 100}%`;
            p.style.top = `${Math.random() * 100}%`;
            track.appendChild(p);
        }
    }

    function bindEvents() {
        // View Tabs
        document.querySelectorAll('.nav-tab').forEach((btn) => {
            btn.addEventListener('click', () => switchView(btn.dataset.view));
        });

        // Source Switch
        document.querySelectorAll('.source-btn').forEach((btn) => {
            btn.addEventListener('click', () => setSourceMode(btn.dataset.source));
        });

        // Theme Switcher
        document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
            btn.addEventListener('click', () => setTheme(btn.dataset.themeBtn));
        });

        // Toolbox Toggle
        document.getElementById('toolbox-toggle-btn')?.addEventListener('click', () => {
            el.toolbox?.classList.toggle('active');
        });

        // Sliders
        document.getElementById('freq-slider')?.addEventListener('input', (e) => {
            state.scanIntervalMs = parseInt(e.target.value, 10);
            if (el.freqVal) el.freqVal.innerText = `${state.scanIntervalMs}ms`;
            restartSyncTimer();
        });

        document.getElementById('range-slider')?.addEventListener('input', (e) => {
            state.maxRangeCm = parseInt(e.target.value, 10);
            if (el.rangeVal) el.rangeVal.innerText = `${state.maxRangeCm}cm`;
        });

        document.getElementById('alert-slider')?.addEventListener('input', (e) => {
            state.alertThresholdCm = parseInt(e.target.value, 10);
            if (el.alertVal) el.alertVal.innerText = `${state.alertThresholdCm}cm`;
        });

        // Radar HUD Buttons
        el.sweepToggleBtn?.addEventListener('click', () => {
            state.sweepMode = state.sweepMode === '360' ? '180' : '360';
            el.sweepToggleBtn.innerText = `ARC: ${state.sweepMode}°`;
            if (el.radarModeBadge) el.radarModeBadge.innerText = `[ARC: ${state.sweepMode}°]`;
            resizeRadarCanvas();
        });

        el.cloudToggleBtn?.addEventListener('click', () => {
            state.persistCloud = !state.persistCloud;
            el.cloudToggleBtn.classList.toggle('active', state.persistCloud);
            el.cloudToggleBtn.innerText = state.persistCloud ? 'CLOUD: ON' : 'CLOUD: OFF';
        });

        el.audioToggleBtn?.addEventListener('click', () => {
            state.audioAlert = !state.audioAlert;
            el.audioToggleBtn.classList.toggle('active', state.audioAlert);
            el.audioToggleBtn.innerText = state.audioAlert ? 'SONAR BEEP: ON' : 'SONAR BEEP: OFF';
        });

        document.getElementById('btn-clear-cloud')?.addEventListener('click', () => {
            state.pointCloud = [];
            addLog('Cleared persistent spatial point cloud.', 'ok');
        });

        document.getElementById('btn-snap-radar')?.addEventListener('click', exportRadarPNG);

        // Chaos Inspector
        document.getElementById('btn-run-chaos')?.addEventListener('click', renderChaosPhaseSpace);

        // Telemetry Toolbar
        el.filterInput?.addEventListener('input', (e) => {
            state.filterQuery = e.target.value;
            renderCaptureTable();
        });

        el.pauseBtn?.addEventListener('click', () => {
            state.isPaused = !state.isPaused;
            el.pauseBtn.innerText = state.isPaused ? '▶ Resume Capture' : '⏸ Pause Capture';
            el.pauseBtn.classList.toggle('active', state.isPaused);
            addLog(state.isPaused ? 'Capture paused by researcher.' : 'Capture resumed.', 'warn');
        });

        document.getElementById('btn-clear-records')?.addEventListener('click', () => {
            state.records = [];
            updateTelemetryStatistics();
            renderCaptureTable();
            updateCryptoInspector('', '0.000000', 'N/A');
            addLog('Cleared packet capture buffer.', 'warn');
        });

        document.getElementById('btn-export-csv')?.addEventListener('click', exportCSV);
        document.getElementById('btn-export-json')?.addEventListener('click', exportJSON);

        // Gallery & Reset
        document.getElementById('btn-open-gallery')?.addEventListener('click', () => toggleGallery(true));
        document.getElementById('btn-close-gallery')?.addEventListener('click', () => toggleGallery(false));
        document.getElementById('btn-reset-all')?.addEventListener('click', () => location.reload());

        // Keyboard Shortcuts
        window.addEventListener('keydown', (e) => {
            if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
            if (e.key === '1') switchView('radar');
            else if (e.key === '2') switchView('crypto');
            else if (e.key === '3') switchView('telemetry');
            else if (e.key.toLowerCase() === 'm') setSourceMode(state.sourceMode === 'live' ? 'sim' : 'live');
            else if (e.key.toLowerCase() === 'e') exportCSV();
            else if (e.key.toLowerCase() === 'g') toggleGallery(true);
            else if (e.code === 'Space') {
                e.preventDefault();
                el.pauseBtn?.click();
            }
        });

        window.addEventListener('resize', () => {
            resizeRadarCanvas();
            if (state.activeView === 'crypto') renderChaosPhaseSpace();
        });
    }

    function init() {
        setTheme('dark');
        initCharts();
        initAmbientParticles();
        bindEvents();
        setupRadarMouseInspector();
        resizeRadarCanvas();
        renderRadar();
        renderChaosPhaseSpace();
        updateCryptoInspector('', '0.000000', 'None');

        // Clock
        const updateClock = () => {
            if (el.clock) el.clock.innerText = new Date().toLocaleTimeString('en-GB');
        };
        updateClock();
        setInterval(updateClock, 1000);

        // Register PWA Service Worker
        if ('serviceWorker' in navigator) {
            window.addEventListener('load', () => {
                navigator.serviceWorker.register('/static/sw.js').catch(() => {});
            });
        }

        addLog('HC-LEP Research Workbench initialized. Press [M] for Simulator or [1/2/3] to switch views.', 'ok');
        restartSyncTimer();
    }

    init();
})();
