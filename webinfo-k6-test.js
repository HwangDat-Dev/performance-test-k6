import { check, group, sleep } from "k6";
import http from "k6/http";
import { Counter, Rate, Trend } from "k6/metrics";
import { randomItem } from "https://jslib.k6.io/k6-utils/1.2.0/index.js";

// ================================
// CONFIGURATION - Minikube Local
// ================================

// Base URLs - Thay đổi theo cấu hình minikube của bạn
// Option 1: Direct backend (qua port-forward hoặc NodePort)
const BACKEND_URL = __ENV.BACKEND_URL || "http://localhost:8080";
// Option 2: Frontend proxy (nếu muốn test qua Next.js proxy)
const FRONTEND_URL = __ENV.FRONTEND_URL || "http://localhost:3900";

// Chọn URL để test (mặc định là backend trực tiếp)
const USE_FRONTEND_PROXY = (__ENV.USE_FRONTEND_PROXY || "false").toLowerCase() === "true";
const BASE_URL = USE_FRONTEND_PROXY ? FRONTEND_URL : BACKEND_URL;
const API_PREFIX = USE_FRONTEND_PROXY ? "/api" : "/api/webinfo";

// Auth token (nếu cần)
const TOKEN = __ENV.TOKEN || "";

// ================================
// CUSTOM METRICS
// ================================

// Response time metrics
const newsLatency = new Trend("news_latency_ms");
const jobsLatency = new Trend("jobs_latency_ms");
const productsLatency = new Trend("products_latency_ms");
const servicesLatency = new Trend("services_latency_ms");

// Error tracking
const http4xx = new Counter("http_4xx");
const http5xx = new Counter("http_5xx");
const businessFail = new Counter("business_fail");

// Success rates
const okRate = new Rate("ok_rate");
const newsOkRate = new Rate("news_ok_rate");
const jobsOkRate = new Rate("jobs_ok_rate");
const productsOkRate = new Rate("products_ok_rate");
const servicesOkRate = new Rate("services_ok_rate");

// ================================
// TEST OPTIONS / SCENARIOS
// ================================

export const options = {
    scenarios: {
        // Scenario 1: Smoke Test - Kiểm tra hệ thống có hoạt động không
        smoke: {
            executor: "constant-vus",
            vus: 1,
            duration: "30s",
            tags: { scenario: "smoke" },
            exec: "smokeTest",
        },

        // Scenario 2: Load Test - Traffic bình thường
        load: {
            executor: "ramping-vus",
            startTime: "40s",
            startVUs: 0,
            stages: [
                { duration: "30s", target: 20 },  // Ramp-up
                { duration: "1m", target: 50 },   // Giữ ổn định
                { duration: "30s", target: 0 },   // Ramp-down
            ],
            gracefulRampDown: "15s",
            tags: { scenario: "load" },
            exec: "loadTest",
        },

        // Scenario 3: Stress Test - Đẩy lên giới hạn
        stress: {
            executor: "ramping-vus",
            startTime: "3m",
            startVUs: 0,
            stages: [
                { duration: "30s", target: 50 },
                { duration: "30s", target: 100 },
                { duration: "30s", target: 150 },
                { duration: "30s", target: 200 },
                { duration: "30s", target: 0 },
            ],
            gracefulRampDown: "20s",
            tags: { scenario: "stress" },
            exec: "stressTest",
        },

        // Scenario 4: Spike Test - Tăng đột ngột
        spike: {
            executor: "ramping-vus",
            startTime: "6m",
            startVUs: 0,
            stages: [
                { duration: "10s", target: 150 },  // Tăng đột ngột
                { duration: "30s", target: 150 },  // Giữ peak
                { duration: "10s", target: 0 },    // Giảm nhanh
            ],
            gracefulRampDown: "10s",
            tags: { scenario: "spike" },
            exec: "spikeTest",
        },

        // Scenario 5: API Mix Test - Test nhiều endpoints cùng lúc
        apiMix: {
            executor: "constant-vus",
            startTime: "7m",
            vus: 30,
            duration: "2m",
            tags: { scenario: "api_mix" },
            exec: "apiMixTest",
        },
    },

    thresholds: {
        // Overall SLA
        http_req_duration: ["p(95)<500", "p(99)<1000"],
        http_req_failed: ["rate<0.01"],
        ok_rate: ["rate>0.99"],

        // Per-endpoint thresholds
        news_latency_ms: ["p(95)<400"],
        jobs_latency_ms: ["p(95)<400"],
        products_latency_ms: ["p(95)<400"],
        services_latency_ms: ["p(95)<400"],

        // Error counters (không fail build, chỉ quan sát)
        http_4xx: ["count<10000"],
        http_5xx: ["count<1000"],
    },
};

// ================================
// HELPER FUNCTIONS
// ================================

function buildHeaders() {
    const headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
    };
    if (TOKEN) {
        headers["Authorization"] = TOKEN.startsWith("Bearer ") ? TOKEN : `Bearer ${TOKEN}`;
    }
    return headers;
}

function classifyStatus(res) {
    if (res.status >= 400 && res.status < 500) http4xx.add(1);
    if (res.status >= 500) http5xx.add(1);
}

function validateJsonResponse(res, dataField = null) {
    try {
        if (res.status >= 400) return false;

        const contentType = res.headers["Content-Type"];
        if (!contentType || !contentType.includes("application/json")) return false;

        const json = res.json();
        if (dataField && json[dataField] === undefined) return false;

        return true;
    } catch (e) {
        return false;
    }
}

function makeRequest(method, path, body = null, latencyTrend = null) {
    const url = `${BASE_URL}${API_PREFIX}${path}`;
    const params = {
        headers: buildHeaders(),
        tags: { name: `${method} ${path}` },
    };

    let res;
    if (method === "GET") {
        res = http.get(url, params);
    } else if (method === "POST") {
        res = http.post(url, body ? JSON.stringify(body) : null, params);
    } else if (method === "PUT") {
        res = http.put(url, body ? JSON.stringify(body) : null, params);
    } else if (method === "DELETE") {
        res = http.del(url, null, params);
    }

    if (latencyTrend) {
        latencyTrend.add(res.timings.duration);
    }

    classifyStatus(res);
    return res;
}

// ================================
// TEST SCENARIOS
// ================================

// Smoke Test - Kiểm tra cơ bản
export function smokeTest() {
    group("Smoke Test - Health Check", () => {
        // Test News API
        const newsRes = makeRequest("GET", "/news", null, newsLatency);
        const newsOk = check(newsRes, {
            "news - status < 400": (r) => r.status < 400,
        });
        newsOkRate.add(newsOk);
        okRate.add(newsOk);

        sleep(1);

        // Test Jobs API
        const jobsRes = makeRequest("GET", "/jobs", null, jobsLatency);
        const jobsOk = check(jobsRes, {
            "jobs - status < 400": (r) => r.status < 400,
        });
        jobsOkRate.add(jobsOk);
        okRate.add(jobsOk);

        sleep(1);
    });
}

// Load Test - Traffic bình thường
export function loadTest() {
    const endpoints = [
        { path: "/news", latency: newsLatency, rate: newsOkRate },
        { path: "/jobs", latency: jobsLatency, rate: jobsOkRate },
        { path: "/products", latency: productsLatency, rate: productsOkRate },
        { path: "/services", latency: servicesLatency, rate: servicesOkRate },
    ];

    group("Load Test", () => {
        const endpoint = randomItem(endpoints);
        const res = makeRequest("GET", endpoint.path, null, endpoint.latency);

        const success = check(res, {
            [`${endpoint.path} - status < 400`]: (r) => r.status < 400,
            [`${endpoint.path} - is JSON`]: (r) => validateJsonResponse(r),
        });

        endpoint.rate.add(success);
        okRate.add(success);
    });

    sleep(Math.random() * 0.5 + 0.3);
}

// Stress Test - Đẩy lên giới hạn
export function stressTest() {
    group("Stress Test", () => {
        // News với pagination
        const page = Math.floor(Math.random() * 5) + 1;
        const newsRes = makeRequest("GET", `/news?page=${page}&pageSize=10`, null, newsLatency);
        const newsOk = check(newsRes, {
            "news paginated - status < 400": (r) => r.status < 400,
        });
        newsOkRate.add(newsOk);
        okRate.add(newsOk);

        // Jobs listing
        const jobsRes = makeRequest("GET", "/jobs", null, jobsLatency);
        const jobsOk = check(jobsRes, {
            "jobs - status < 400": (r) => r.status < 400,
        });
        jobsOkRate.add(jobsOk);
        okRate.add(jobsOk);
    });

    sleep(Math.random() * 0.3 + 0.2);
}

// Spike Test - Tăng đột ngột
export function spikeTest() {
    group("Spike Test", () => {
        // Gọi nhiều endpoint nhanh
        const newsRes = makeRequest("GET", "/news", null, newsLatency);
        const productsRes = makeRequest("GET", "/products", null, productsLatency);
        const servicesRes = makeRequest("GET", "/services", null, servicesLatency);

        const allOk = check(
            { news: newsRes, products: productsRes, services: servicesRes },
            {
                "all endpoints < 400": (responses) =>
                    responses.news.status < 400 &&
                    responses.products.status < 400 &&
                    responses.services.status < 400,
            }
        );

        okRate.add(allOk);
    });

    sleep(Math.random() * 0.2 + 0.1);
}

// API Mix Test - Giả lập user thực tế
export function apiMixTest() {
    group("API Mix - User Journey", () => {
        // 1. Xem danh sách tin tức
        const newsListRes = makeRequest("GET", "/news?page=1&pageSize=5", null, newsLatency);
        check(newsListRes, {
            "news list - success": (r) => r.status < 400,
        });
        sleep(0.5);

        // 2. Xem danh sách việc làm
        const jobsListRes = makeRequest("GET", "/jobs", null, jobsLatency);
        check(jobsListRes, {
            "jobs list - success": (r) => r.status < 400,
        });
        sleep(0.5);

        // 3. Xem sản phẩm
        const productsRes = makeRequest("GET", "/products", null, productsLatency);
        check(productsRes, {
            "products - success": (r) => r.status < 400,
        });
        sleep(0.5);

        // 4. Xem dịch vụ
        const servicesRes = makeRequest("GET", "/services", null, servicesLatency);
        check(servicesRes, {
            "services - success": (r) => r.status < 400,
        });
    });

    sleep(Math.random() * 0.5 + 0.5);
}

// ================================
// DEFAULT FUNCTION (fallback)
// ================================

export default function () {
    loadTest();
}

// ================================
// SUMMARY REPORT
// ================================

export function handleSummary(data) {
    const p95 = data.metrics.http_req_duration?.values?.["p(95)"];
    const p99 = data.metrics.http_req_duration?.values?.["p(99)"];
    const failRate = data.metrics.http_req_failed?.values?.rate;
    const ok = data.metrics.ok_rate?.values?.rate;

    const newsP95 = data.metrics.news_latency_ms?.values?.["p(95)"];
    const jobsP95 = data.metrics.jobs_latency_ms?.values?.["p(95)"];
    const productsP95 = data.metrics.products_latency_ms?.values?.["p(95)"];
    const servicesP95 = data.metrics.services_latency_ms?.values?.["p(95)"];

    return {
        stdout: `
╔════════════════════════════════════════════════════════════════╗
║               WEBINFO PERFORMANCE TEST SUMMARY                  ║
╠════════════════════════════════════════════════════════════════╣
║  BASE URL: ${BASE_URL.padEnd(50)} ║
╠════════════════════════════════════════════════════════════════╣
║  OVERALL METRICS                                                ║
║  ─────────────────────────────────────────────────────────────  ║
║  p95 Latency:      ${p95?.toFixed(2).padEnd(10)} ms (SLA: < 500ms)          ║
║  p99 Latency:      ${p99?.toFixed(2).padEnd(10)} ms (SLA: < 1000ms)         ║
║  HTTP Fail Rate:   ${(failRate * 100).toFixed(2).padEnd(10)} % (SLA: < 1%)             ║
║  OK Rate:          ${(ok * 100).toFixed(2).padEnd(10)} % (SLA: > 99%)            ║
╠════════════════════════════════════════════════════════════════╣
║  PER-ENDPOINT P95 LATENCY                                       ║
║  ─────────────────────────────────────────────────────────────  ║
║  /news:            ${newsP95?.toFixed(2).padEnd(10)} ms                         ║
║  /jobs:            ${jobsP95?.toFixed(2).padEnd(10)} ms                         ║
║  /products:        ${productsP95?.toFixed(2).padEnd(10)} ms                         ║
║  /services:        ${servicesP95?.toFixed(2).padEnd(10)} ms                         ║
╠════════════════════════════════════════════════════════════════╣
║  ERROR COUNTS                                                   ║
║  ─────────────────────────────────────────────────────────────  ║
║  4xx Errors:       ${(data.metrics.http_4xx?.values?.count ?? 0).toString().padEnd(10)}                              ║
║  5xx Errors:       ${(data.metrics.http_5xx?.values?.count ?? 0).toString().padEnd(10)}                              ║
║  Business Fails:   ${(data.metrics.business_fail?.values?.count ?? 0).toString().padEnd(10)}                              ║
╚════════════════════════════════════════════════════════════════╝
`,
    };
}
