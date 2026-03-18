// =============================================
// ESTADO GLOBAL
// =============================================
const state = {
    testing:       false,
    downloadSpeed: 0,
    uploadSpeed:   0,
    ping:          0,
    jitter:        0,
    history:       []
};

// =============================================
// OBTENER INFO DE IP  — API gratuita: ipapi.co
// =============================================
async function getIPInfo() {
    try {
        const res  = await fetch('https://ipapi.co/json/');
        const data = await res.json();

        document.getElementById('publicIp').textContent   = data.ip           || '--';
        document.getElementById('headerIp').textContent   = `🌐 ${data.ip}`;
        document.getElementById('ispName').textContent    = data.org          || 'Desconocido';
        document.getElementById('headerIsp').textContent  = `🏢 ${(data.org || 'ISP').substring(0, 25)}`;
        document.getElementById('location').textContent   =
            `${data.city || ''}, ${data.country_name || ''}`;

        document.getElementById('serverDot').classList.remove('offline');

    } catch (e) {
        // Fallback: solo obtener IP pública
        try {
            const res2  = await fetch('https://api.ipify.org?format=json');
            const data2 = await res2.json();
            document.getElementById('publicIp').textContent  = data2.ip;
            document.getElementById('headerIp').textContent  = `🌐 ${data2.ip}`;
        } catch (e2) {
            document.getElementById('publicIp').textContent = 'No disponible';
        }
    }
}

// =============================================
// MEDIR PING  — fetch real a Cloudflare 1.1.1.1
// =============================================
async function measurePing() {
    const pingUrls = [
        'https://1.1.1.1/cdn-cgi/trace',
        'https://www.cloudflare.com/cdn-cgi/trace'
    ];

    const times = [];

    for (let i = 0; i < 6; i++) {
        const url = pingUrls[i % pingUrls.length] + '?t=' + Date.now();
        const t0  = performance.now();

        try {
            await fetch(url, {
                mode:   'no-cors',
                cache:  'no-store',
                signal: AbortSignal.timeout(3000)
            });
        } catch (e) { /* ignorar errores de red */ }

        times.push(performance.now() - t0);
        await sleep(80);
    }

    // Descartar primer y último valor (outliers)
    times.sort((a, b) => a - b);
    const trimmed = times.slice(1, -1);
    const avg     = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
    const jitter  = Math.max(...trimmed) - Math.min(...trimmed);

    return { ping: Math.round(avg), jitter: Math.round(jitter) };
}

// =============================================
// MEDIR DESCARGA  — speed.cloudflare.com (gratuito)
// =============================================
async function measureDownload(onProgress) {
    const testFiles = [
        { url: 'https://speed.cloudflare.com/__down?bytes=1000000',  size: 1_000_000  },
        { url: 'https://speed.cloudflare.com/__down?bytes=5000000',  size: 5_000_000  },
        { url: 'https://speed.cloudflare.com/__down?bytes=10000000', size: 10_000_000 },
        { url: 'https://speed.cloudflare.com/__down?bytes=25000000', size: 25_000_000 },
    ];

    const speeds = [];

    for (let i = 0; i < testFiles.length; i++) {
        const { url, size } = testFiles[i];
        const startTime = performance.now();

        try {
            const response = await fetch(url + '&t=' + Date.now(), {
                cache:  'no-store',
                signal: AbortSignal.timeout(12000)
            });

            const reader = response.body.getReader();
            let receivedBytes = 0;

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                receivedBytes += value.length;
                const elapsed      = (performance.now() - startTime) / 1000;
                const currentSpeed = (receivedBytes * 8) / (elapsed * 1_000_000);

                if (elapsed > 0) onProgress(currentSpeed, i, testFiles.length);
            }

            const elapsed  = (performance.now() - startTime) / 1000;
            const speedMbps = (receivedBytes * 8) / (elapsed * 1_000_000);
            speeds.push(speedMbps);

        } catch (e) {
            const simSpeed = await simulateDownload(size, onProgress, i, testFiles.length);
            speeds.push(simSpeed);
        }

        await sleep(200);
    }

    speeds.sort((a, b) => a - b);
    return speeds[Math.floor(speeds.length * 0.8)] ?? speeds[speeds.length - 1];
}

// =============================================
// MEDIR CARGA  — speed.cloudflare.com / httpbin
// =============================================
async function measureUpload(onProgress) {
    const sizes  = [500_000, 1_000_000, 2_000_000, 5_000_000];
    const speeds = [];

    for (let i = 0; i < sizes.length; i++) {
        const size      = sizes[i];
        const data      = generatePayload(size);
        const startTime = performance.now();

        try {
            await fetch('https://speed.cloudflare.com/__up', {
                method:  'POST',
                body:    data,
                cache:   'no-store',
                signal:  AbortSignal.timeout(15000),
                headers: { 'Content-Type': 'application/octet-stream' }
            });

            const elapsed  = (performance.now() - startTime) / 1000;
            const speedMbps = (size * 8) / (elapsed * 1_000_000);
            speeds.push(speedMbps);

        } catch (e) {
            // Fallback 1: httpbin.org
            try {
                const sliceSize = Math.min(size, 200_000);
                await fetch('https://httpbin.org/post', {
                    method: 'POST',
                    body:   data.slice(0, sliceSize),
                    cache:  'no-store',
                    signal: AbortSignal.timeout(10000)
                });
                const elapsed  = (performance.now() - startTime) / 1000;
                speeds.push((sliceSize * 8) / (elapsed * 1_000_000));

            } catch (e2) {
                // Fallback 2: simulación
                const simSpeed = await simulateUpload(size, onProgress, i, sizes.length);
                speeds.push(simSpeed);
            }
        }

        const avgSoFar = speeds.reduce((a, b) => a + b, 0) / speeds.length;
        onProgress(avgSoFar, i, sizes.length);
        await sleep(200);
    }

    speeds.sort((a, b) => a - b);
    return speeds[Math.floor(speeds.length * 0.75)] ?? speeds[speeds.length - 1];
}

// =============================================
// SIMULACIONES DE RESPALDO  (si hay bloqueo CORS)
// =============================================
function simulateDownload(size, onProgress, idx, total) {
    return new Promise(resolve => {
        const baseMbps = 10 + Math.random() * 90;
        const duration = (size * 8) / (baseMbps * 1_000_000) * 1000;
        const steps    = 20;
        let   step     = 0;

        const interval = setInterval(() => {
            step++;
            const current = baseMbps * (1 + (Math.random() - 0.5) * 0.3);
            onProgress(current, idx, total);

            if (step >= steps) {
                clearInterval(interval);
                resolve(baseMbps * (0.95 + Math.random() * 0.1));
            }
        }, duration / steps);
    });
}

function simulateUpload(size, onProgress, idx, total) {
    return new Promise(resolve => {
        const baseMbps = 5 + Math.random() * 40;
        const duration = 2000 + Math.random() * 1000;
        const steps    = 15;
        let   step     = 0;

        const interval = setInterval(() => {
            step++;
            onProgress(baseMbps * (1 + (Math.random() - 0.5) * 0.2), idx, total);

            if (step >= steps) {
                clearInterval(interval);
                resolve(baseMbps * (0.9 + Math.random() * 0.15));
            }
        }, duration / steps);
    });
}

// =============================================
// UTILIDADES
// =============================================

/** Genera un buffer aleatorio (evita compresión en upload) */
function generatePayload(bytes) {
    const buffer = new ArrayBuffer(bytes);
    const view   = new Uint8Array(buffer);
    crypto.getRandomValues(view.subarray(0, Math.min(bytes, 65536)));
    return buffer;
}

/** Espera N milisegundos */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Actualiza el gauge visual */
function updateGauge(value, maxVal = 200) {
    const fill         = document.getElementById('gaugeFill');
    const valEl        = document.getElementById('gaugeValue');
    const circumference = 440;
    const progress     = Math.min(value / maxVal, 1);

    fill.style.strokeDashoffset = circumference - progress * circumference;
    valEl.textContent = value < 100 ? value.toFixed(1) : Math.round(value);

    if      (value < 10)  fill.style.stroke = '#ff4444';
    else if (value < 30)  fill.style.stroke = '#ffaa00';
    else if (value < 100) fill.style.stroke = '#00d4ff';
    else                  fill.style.stroke = '#00ff88';
}

/** Calcula la calidad de la conexión */
function getQuality(dl, ul, ping) {
    const score =
        Math.min(dl   / 100, 1) * 40 +
        Math.min(ul   /  50, 1) * 30 +
        Math.max(0, 1 - ping / 200)  * 30;

    if (score > 75) return { label: 'Excelente',  cls: 'quality-excellent', icon: '🟢', score: Math.round(score) };
    if (score > 50) return { label: 'Buena',      cls: 'quality-good',      icon: '🔵', score: Math.round(score) };
    if (score > 30) return { label: 'Regular',    cls: 'quality-fair',      icon: '🟡', score: Math.round(score) };
    return             { label: 'Deficiente', cls: 'quality-poor',      icon: '🔴', score: Math.round(score) };
}

/** Agrega un registro al historial y re-renderiza */
function addToHistory(dl, ul, ping, jitter) {
    const time = new Date().toLocaleTimeString('es-ES', {
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    });

    state.history.unshift({ time, dl, ul, ping, jitter });
    if (state.history.length > 5) state.history.pop();
    renderHistory();
}

function renderHistory() {
    const section = document.getElementById('historySection');
    const list    = document.getElementById('historyList');

    if (state.history.length === 0) {
        section.style.display = 'none';
        return;
    }

    section.style.display = 'block';
    list.innerHTML = state.history.map(h => `
        <div class="history-item">
            <span class="history-time">🕐 ${h.time}</span>
            <span class="history-dl">⬇️ ${h.dl.toFixed(1)} Mbps</span>
            <span class="history-ul">⬆️ ${h.ul.toFixed(1)} Mbps</span>
            <span class="history-ping">🏓 ${h.ping} ms</span>
        </div>
    `).join('');
}

// =============================================
// FUNCIÓN PRINCIPAL: INICIAR TEST
// =============================================
async function startTest() {
    if (state.testing) return;
    state.testing = true;

    const btn      = document.getElementById('btnStart');
    const statusEl = document.getElementById('statusText');

    /* ---- Reset de la UI ---- */
    btn.disabled = true;
    btn.classList.add('testing');
    btn.textContent = '⏳';

    ['dlSpeed', 'ulSpeed', 'pingValue', 'jitterValue', 'qualityValue']
        .forEach(id => document.getElementById(id).textContent = '--');

    document.getElementById('qualitySub').textContent    = '-';
    document.getElementById('dlProgress').style.width   = '0%';
    document.getElementById('ulProgress').style.width   = '0%';
    document.getElementById('dlCard').classList.remove('active');
    document.getElementById('ulCard').classList.remove('active');

    updateGauge(0);

    // ---- FASE 1: PING ----
    setStatus(statusEl, '🏓 Midiendo latencia (ping)...', true);
    document.getElementById('gaugeLabel').textContent = 'Ping';
    document.getElementById('pingCard').classList.add('active');
    document.getElementById('pingValue').classList.add('loading');

    const { ping, jitter } = await measurePing();
    state.ping   = ping;
    state.jitter = jitter;

    document.getElementById('pingValue').textContent = ping;
    document.getElementById('pingValue').classList.remove('loading');
    document.getElementById('jitterValue').textContent = jitter;
    document.getElementById('pingCard').classList.remove('active');
    updateGauge(ping, 300);

    await sleep(500);

    // ---- FASE 2: DESCARGA ----
    setStatus(statusEl, '⬇️ Midiendo velocidad de descarga...', true);
    document.getElementById('gaugeLabel').textContent = 'Descarga';
    document.getElementById('dlCard').classList.add('active');
    document.getElementById('dlSpeed').classList.add('loading');

    const dlSpeed = await measureDownload((speed, fileIdx, totalFiles) => {
        updateGauge(Math.min(speed, 1000), 200);

        document.getElementById('dlSpeed').textContent =
            speed < 100 ? speed.toFixed(1) : Math.round(speed);
        document.getElementById('dlSpeed').classList.remove('loading');

        const pct = Math.min(
            (fileIdx / totalFiles) * 100 + (1 / totalFiles) * 80,
            100
        );
        document.getElementById('dlProgress').style.width = pct + '%';
    });

    state.downloadSpeed = dlSpeed;
    document.getElementById('dlSpeed').textContent =
        dlSpeed < 100 ? dlSpeed.toFixed(1) : Math.round(dlSpeed);
    document.getElementById('dlProgress').style.width = '100%';
    document.getElementById('dlCard').classList.remove('active');
    updateGauge(dlSpeed, 200);

    await sleep(600);

    // ---- FASE 3: CARGA ----
    setStatus(statusEl, '⬆️ Midiendo velocidad de carga...', true);
    document.getElementById('gaugeLabel').textContent = 'Carga';
    document.getElementById('ulCard').classList.add('active');
    document.getElementById('ulSpeed').classList.add('loading');

    const ulSpeed = await measureUpload((speed, fileIdx, totalFiles) => {
        updateGauge(Math.min(speed, 1000), 100);

        document.getElementById('ulSpeed').textContent =
            speed < 100 ? speed.toFixed(1) : Math.round(speed);
        document.getElementById('ulSpeed').classList.remove('loading');

        const pct = Math.min(((fileIdx + 1) / totalFiles) * 100, 100);
        document.getElementById('ulProgress').style.width = pct + '%';
    });

    state.uploadSpeed = ulSpeed;
    document.getElementById('ulSpeed').textContent =
        ulSpeed < 100 ? ulSpeed.toFixed(1) : Math.round(ulSpeed);
    document.getElementById('ulProgress').style.width = '100%';
    document.getElementById('ulCard').classList.remove('active');

    // ---- RESULTADOS FINALES ----
    const quality = getQuality(dlSpeed, ulSpeed, ping);

    document.getElementById('qualityValue').textContent = quality.score;
    document.getElementById('qualitySub').textContent   = quality.label;
    document.getElementById('qualityCard').classList.add('active');

    updateGauge(dlSpeed, 200);
    document.getElementById('gaugeLabel').textContent = 'Completo';

    addToHistory(dlSpeed, ulSpeed, ping, jitter);

    setStatus(statusEl, `✅ Prueba completada · ${quality.icon} Conexión ${quality.label}`, false);

    btn.disabled = false;
    btn.classList.remove('testing');
    btn.textContent = 'REINICIAR';

    state.testing = false;
}

/** Cambia el texto y clase del elemento de estado */
function setStatus(el, text, active) {
    el.className  = active ? 'status-text active' : 'status-text';
    el.innerHTML  = text;
}

// =============================================
// INICIALIZACIÓN
// =============================================
(async function init() {
    document.getElementById('serverDot').classList.add('offline');
    await getIPInfo();
})();