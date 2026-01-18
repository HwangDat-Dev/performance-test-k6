import { check, group, sleep } from "k6";
import http from "k6/http";
import { Counter, Rate, Trend } from "k6/metrics";

// ====== ENV ======
const BASE_URL = __ENV.BASE_URL || "http://localhost:8080";
const API_PATH = __ENV.API_PATH || "/api/webinfo/news";
const URL = `${BASE_URL}${API_PATH}`;

const TOKEN = __ENV.TOKEN || ""; // nếu API cần auth: export TOKEN="Bearer xxx" hoặc "xxx" tùy bạn
const EXPECT_JSON = (__ENV.EXPECT_JSON || "true").toLowerCase() === "true";

// business field (tuỳ API bạn). Nếu không có thì để trống và chỉ check status.
const SUCCESS_FIELD = __ENV.SUCCESS_FIELD || ""; // ví dụ: "success"
const DATA_FIELD = __ENV.DATA_FIELD || "";       // ví dụ: "data"

// ====== CUSTOM METRICS ======
const ttfb = new Trend("ttfb_ms");           // thời gian phản hồi (ms)
const http4xx = new Counter("http_4xx");
const http5xx = new Counter("http_5xx");
const businessFail = new Counter("business_fail");
const okRate = new Rate("ok_rate");

// ====== OPTIONS ======
export const options = {
  scenarios: {
    load: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 50 },
        { duration: "1m", target: 100 },
        { duration: "1m", target: 150 },
        { duration: "30s", target: 0 },
      ],
      gracefulRampDown: "20s",
      tags: { scenario: "load" },
    },

    stress: {
      executor: "ramping-vus",
      startTime: "3m30s",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 200 },
        { duration: "30s", target: 300 },
        { duration: "30s", target: 400 },
        { duration: "30s", target: 500 },
        { duration: "30s", target: 0 },
      ],
      gracefulRampDown: "20s",
      tags: { scenario: "stress" },
    },

    spike: {
      executor: "ramping-vus",
      startTime: "6m30s",
      startVUs: 0,
      stages: [
        { duration: "10s", target: 300 },
        { duration: "30s", target: 300 },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "10s",
      tags: { scenario: "spike" },
    },

    soak: {
      executor: "constant-vus",
      startTime: "7m30s",
      vus: 80,
      duration: "5m",
      tags: { scenario: "soak" },
    },
  },

  thresholds: {
    // ✅ SLA kỹ thuật
    http_req_duration: ["p(95)<500"], // p95 < 500ms
    http_req_failed: ["rate<0.01"],   // lỗi mạng/expected_response < 1%

    // ✅ SLA nghiệp vụ (do mình tự tính qua ok_rate)
    ok_rate: ["rate>0.99"],

    // ✅ Theo dõi lỗi 4xx/5xx (không set fail build, chỉ để nhìn)
    http_4xx: ["count<1000000"],
    http_5xx: ["count<1000000"],
  },
};

// ====== HELPERS ======
function buildHeaders() {
  const headers = { accept: "*/*" };

  // Nếu bạn set TOKEN="Bearer xxx" thì giữ nguyên, nếu set TOKEN="xxx" thì tự thêm Bearer
  if (TOKEN) {
    headers["Authorization"] = TOKEN.startsWith("Bearer ") ? TOKEN : `Bearer ${TOKEN}`;
  }

  return headers;
}

function classifyStatus(res) {
  if (res.status >= 400 && res.status < 500) http4xx.add(1);
  if (res.status >= 500) http5xx.add(1);
}

// ====== MAIN ======
export default function () {
  group("GET news api", () => {
    const params = {
      headers: buildHeaders(),
      tags: {
        name: "GET /webinfo/news", // để Grafana group theo endpoint
        endpoint: API_PATH,
      },
      // Nếu muốn k6 coi 4xx/5xx là failed request:
      // expected_response: (r) => r.status < 400,
    };

    const res = http.get(URL, params);

    // metric time
    ttfb.add(res.timings.duration);

    // phân loại lỗi status
    classifyStatus(res);

    // ====== CHECK kỹ thuật ======
    const statusOk = check(res, {
      "status < 400": (r) => r.status < 400,
    });

    // ====== CHECK business (tuỳ API) ======
    let bizOk = true;

    if (EXPECT_JSON && res.headers["Content-Type"]?.includes("application/json")) {
      try {
        const json = res.json();

        if (SUCCESS_FIELD) {
          const v = json?.[SUCCESS_FIELD];
          // chấp nhận true hoặc "true" hoặc 1
          bizOk = v === true || v === "true" || v === 1;
        }

        if (DATA_FIELD) {
          const data = json?.[DATA_FIELD];
          bizOk = bizOk && data != null;
        }
      } catch (e) {
        // JSON parse fail => business fail
        bizOk = false;
      }
    }

    if (!bizOk) businessFail.add(1);

    // ====== OK RATE ======
    // Một request được coi là OK khi: statusOk && bizOk
    okRate.add(statusOk && bizOk);

    // ====== Think time (giả lập user) ======
    sleep(Math.random() * 0.5 + 0.5); // 0.5s - 1.0s
  });
}

// ====== SUMMARY (in console) ======
export function handleSummary(data) {
  const p95 = data.metrics.http_req_duration?.values?.["p(95)"];
  const failRate = data.metrics.http_req_failed?.values?.rate;
  const ok = data.metrics.ok_rate?.values?.rate;

  return {
    stdout: `
=== SUMMARY (SLA) ===
p95 latency: ${p95?.toFixed?.(2)} ms (SLA: < 500ms)
http_req_failed rate: ${(failRate * 100).toFixed(2)}% (SLA: < 1%)
ok_rate (status + business): ${(ok * 100).toFixed(2)}% (SLA: > 99%)
4xx count: ${data.metrics.http_4xx?.values?.count ?? 0}
5xx count: ${data.metrics.http_5xx?.values?.count ?? 0}
business_fail count: ${data.metrics.business_fail?.values?.count ?? 0}
====================
`,
  };
}
