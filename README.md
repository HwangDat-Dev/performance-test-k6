# Performance Test — k6 + Prometheus + Grafana

Phiên bản rút gọn và chuẩn hoá của hướng dẫn chạy performance test dùng `k6`, gửi metrics về Prometheus và visualize bằng Grafana.

## Tổng quan
- Mục tiêu: chạy Load / Stress / Spike / Soak tests, quan sát VU, RPS, p95 latency, và lỗi.
- Kiến trúc: k6 -> Prometheus (remote write) -> Grafana

## Yêu cầu
- Hệ điều hành: macOS / Linux / Windows (WSL)
- Docker & Docker Compose
- k6 CLI (cài trên macOS: `brew install k6`)

Kiểm tra:

```sh
k6 version
```

## Quickstart — Prometheus + Grafana (Docker)
Từ thư mục `performance_test`, khởi chạy stack:

```sh
docker compose up -d
```

- Prometheus: http://localhost:9090
- Grafana: http://localhost:3000 (user/pass mặc định: `admin` / `admin`)

Tệp cấu hình (ví dụ) — `docker-compose.yml` sẽ mount `prometheus.yml`.

`prometheus.yml` tối thiểu:

```yaml
global:
  scrape_interval: 5s

scrape_configs:
  - job_name: prometheus
    static_configs:
      - targets: ["prometheus:9090"]
```

## Cấu hình Grafana
1. Vào Grafana → Data Sources → Add data source → Chọn `Prometheus`.
2. URL: `http://prometheus:9090` → Save & Test.
3. Import dashboard k6 (Dashboard ID: `19665`) hoặc dashboard k6 OSS Prometheus.

## Script k6
File `main.js` trong thư mục chứa 4 scenario chuẩn: Load, Stress, Spike, Soak. (File ở repo đã chuẩn hoá — mở để xem chi tiết).

## Chạy test (gửi metrics về Prometheus via experimental remote write)
Chạy ví dụ (1 dòng):

```sh
K6_PROMETHEUS_RW_SERVER_URL="http://localhost:9090/api/v1/write" \
BASE_URL="http://localhost:8080" \
API_PATH="/api/webinfo/news" \
k6 run -o experimental-prometheus-rw main.js
```

Ghi chú:
- Không dùng biến môi trường `PATH` cho API; dùng `API_PATH`.
- Nếu API cần Authorization: `TOKEN="Bearer <YOUR_TOKEN>"`

## Dashboard & Metrics cần quan sát
- VUs (số user ảo)
- http_req_s (RPS)
- HTTP Request Duration (p95)
- HTTP request failures (4xx, 5xx)

Ngưỡng tham khảo để coi là OK:
- p95 < 500ms
- http_req_failed < 1%
- ok_rate > 99%

Không OK nếu:
- p95 tăng mạnh dưới stress
- RPS tụt khi VU tăng
- xuất hiện 5xx hoặc ok_rate < 99%

## Các scenario (ý nghĩa)
- Load: tải bình thường (daily traffic)
- Stress: đẩy quá ngưỡng để xác định điểm sập
- Spike: tăng đột ngột (event, sale)
- Soak: chạy lâu để phát hiện memory leak hoặc degrade

## Các lỗi thường gặp & cách khắc phục
- `zsh: command not found: k6`: kiểm tra cài đặt `k6` và PATH (cài lại bằng `brew install k6` trên macOS).
- Grafana không có data: chắc chắn chạy k6 với `-o experimental-prometheus-rw`, URL Prometheus đúng, và đã import dashboard.

## Mở rộng (Next steps)
- Thay vì ramping VU, test theo RPS (ramping-arrival-rate).
- Map kết quả vào K8s HPA thresholds.
- So sánh kết quả local vs production.
- Thêm alert (Slack) khi SLA fail.

## File liên quan
- `docker-compose.yml` — stack Prometheus + Grafana
- `prometheus.yml` — config Prometheus
- `main.js` — script k6

---

Nếu bạn muốn, tôi có thể:
- commit thay đổi này,
- thêm ví dụ `docker-compose.yml` và `prometheus.yml` đầy đủ vào repo,
- hoặc mở `main.js` để chuẩn hoá header và biến môi trường. Chọn bước tiếp theo bạn muốn tôi làm.
