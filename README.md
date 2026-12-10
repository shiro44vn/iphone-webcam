# iPhone Webcam (Local WebRTC -> OBS Studio)

Biến iPhone thành webcam cho PC Windows qua mạng Wi-Fi nội bộ — **miễn phí 100%, không watermark, không cần MacBook/Xcode, không cần thư viện npm**.

## Tính năng
- Chạy trực tiếp trên **Safari iPhone** (không cần cài app iOS).
- Hỗ trợ **Cam trước / Cam sau** miễn phí, 1 chạm.
- Tùy chọn **Dọc 9:16 / Ngang 16:9**, **Giữ nguyên khung / Lấp đầy khung OBS**, **Lật gương**.
- Chế độ **Tối màn hình chống nóng (OLED Black)** + giới hạn bitrate (`480p 24fps` / `720p 24fps` / `720p 30fps`) giúp iPhone mát máy khi họp lâu.
- Nút **Ngắt kết nối (Disconnect)** 1 chạm trên cả iPhone lẫn PC — tắt hẳn camera ngay lập tức.
- Kết nối trực tiếp vào **OBS Studio (Browser Source)** rồi xuất qua **OBS Virtual Camera** cho Zoom, Google Meet, Microsoft Teams, Messenger...

## Yêu cầu
- Windows PC đã cài [Node.js](https://nodejs.org/) (v18+), **OpenSSL** (đi kèm Git for Windows hoặc MSYS2) và [OBS Studio](https://obsproject.com/).
- iPhone và PC dùng chung mạng Wi-Fi nội bộ.

## Cách chạy nhanh
1. Nhấn đúp `Chay-Webcam.bat` (hoặc chạy `node server.js` trong thư mục dự án).
2. Mở bảng điều khiển PC tại `http://127.0.0.1:8080/` và quét mã QR bằng iPhone.
   - *Lần đầu mở trên Safari iPhone*, do dùng chứng chỉ HTTPS tự ký nội bộ, bấm **Hiển thị chi tiết → truy cập trang web này** rồi cấp quyền Camera.
3. Trong **OBS Studio**: thêm nguồn **Browser** với URL `http://127.0.0.1:8080/obs` (1920x1080) → bấm **Start Virtual Camera**.
4. Chọn **OBS Virtual Camera** trong Zoom / Google Meet / Teams / Messenger.
