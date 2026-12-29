# Drive Saver

Tiện ích Chrome lưu PDF, video hoặc cả thư mục đang xem trên Google Drive về máy, kể cả khi file chỉ có quyền xem.

*A Chrome extension that saves the PDF, video or whole folder you are viewing on Google Drive, including view-only files. The interface is in Vietnamese.*

- **PDF:** tự phóng to, cuộn, chụp từng trang rồi ghép lại thành một file PDF.
- **Video:** lấy bản có chất lượng cao nhất Drive đang phát, hoặc mức bạn chọn, và lưu thành MP4 mà không nén lại.
- **Cả thư mục:** chọn file trong danh sách rồi để tiện ích tải lần lượt. File đã tải được ghi nhớ cho lần sau.
- **Chạy trong trình duyệt:** không có máy chủ, không dùng thư viện ngoài, không cần build. Dữ liệu không được gửi tới nơi nào ngoài Google.

> [!IMPORTANT]
> Chỉ dùng với tài liệu bạn có quyền lưu. Chủ file tắt tải xuống thường có lý do: hãy xin phép trước và không chia sẻ lại nội dung. Bạn tự chịu trách nhiệm tuân thủ bản quyền và điều khoản của Google. Dự án này không liên kết với Google.

## Cài đặt

Cần Chrome 116 trở lên.

1. Bấm **Code → Download ZIP** ở trang này rồi giải nén vào một chỗ cố định, hoặc chạy `git clone`.
2. Mở `chrome://extensions` và bật **Chế độ dành cho nhà phát triển**.
3. Bấm **Tải tiện ích đã giải nén**, chọn thư mục `drive-pdf-extension`.
4. Ghim biểu tượng lên thanh công cụ và F5 các tab Drive đang mở.

Để cập nhật, chép đè mã mới, bấm ⟳ trên thẻ tiện ích rồi F5 các tab Drive.

## Cách dùng

**Một file:** mở PDF hoặc video trên Drive rồi bấm biểu tượng. Với video, nút **Chất lượng** trong bảng góc phải cho đổi mức, và mức đã chọn được nhớ lại.

**Cả thư mục:** mở trang thư mục, bấm biểu tượng, chọn file rồi bấm **Bắt đầu tải**. File được lưu vào `Tải xuống/<tên thư mục Drive>`.

### Cần biết trước

- Khi lưu PDF, đừng thu nhỏ hoặc che kín cửa sổ; bị che thì việc chụp tạm dừng. Video chạy nền được.
- PDF tạo ra là ảnh, nên không tìm hay bôi đen chữ được nếu chưa OCR.
- Chất lượng video cao nhất là bản Drive đã xử lý để phát, không phải file gốc.
- Video được ghi tạm vào ổ chứa hồ sơ Chrome trước khi chép sang thư mục Tải xuống, nên ổ đó cần đủ chỗ cho một video.
- Thư mục con không được tải theo; hãy mở riêng từng thư mục.

### Xử lý sự cố

| Thông báo | Cách xử lý |
|---|---|
| Chưa đọc được video | F5 trang, chờ trình phát hiện ra rồi bấm lại |
| Link có thể đã hết hạn | F5 trang; link video chỉ dùng được khoảng 3 giờ |
| Drive chưa có bản MP4 | Drive còn đang xử lý video, thử lại sau |
| Đã lưu, nhưng thiếu N trang | F5 rồi lưu lại file đó |
| Không đủ chỗ cho file tạm | Dọn ổ chứa Chrome hoặc chọn chất lượng thấp hơn |

Lỗi chi tiết nằm trong Console của trang Drive, ở các dòng bắt đầu bằng `[Drive Saver]`.

## Cách hoạt động

```
Trang thư mục Drive    → folder.js → batch.html → mở lần lượt từng file
Trang file có video    → video.js + mp4mux.js
Các trang còn lại      → content.js + pdf.js
```

| File | Vai trò |
|---|---|
| `background.js` | Nhận cú bấm, phân loại trang, gọi `chrome.downloads` |
| `capture.js` | Giữ lại danh sách luồng video mà trang Drive nhận được |
| `shared.js` | Đọc video, xếp mức chất lượng, đặt tên file |
| `content.js`, `pdf.js` | Chụp từng trang và ghi file PDF |
| `video.js` | Tải video theo đoạn 4 MB vào file tạm |
| `mp4mux.js` | Ghép luồng hình và tiếng thành MP4 |
| `save.js` | Giao file cho Chrome và chờ ghi xong |
| `panel.js` | Bảng tiến trình trên trang |
| `folder.js`, `batch.*` | Đọc danh sách thư mục và chạy hàng đợi |

Tiện ích dựa vào giao diện và API nội bộ của Drive, nên có thể hỏng khi Google thay đổi. Những chỗ dễ hỏng nhất là `PLAYBACK` trong `capture.js`, `readVideo` trong `shared.js`, `findViewer` và `ZOOM_IN` trong `content.js`, và `readFiles` trong `folder.js`.

### Quyền

| Quyền | Lý do |
|---|---|
| `drive.google.com` | Đọc trang đang xem và chạy trong cửa sổ tải |
| `activeTab`, `scripting` | Chèn script vào tab vừa bấm |
| `downloads` | Lưu file và biết khi nào ghi xong |
| `storage` | Nhớ mức chất lượng và danh sách file đã tải |
| `power` | Giữ máy không ngủ khi tải cả thư mục |

Tiện ích không đọc hay lưu cookie. Khi máy chủ từ chối một link video, nó để Chrome gửi lại yêu cầu kèm phiên đăng nhập sẵn có.

## Kiểm thử

Kịch bản chạy tiện ích trên Drive thật, với link công khai:

```powershell
npm install playwright
npx playwright install chromium
node tests/e2e.cjs file "<link PDF hoặc video công khai>"
node tests/e2e.cjs folder "<link thư mục công khai>"
```

Nó xác nhận tiện ích báo thành công và có file được lưu, không kiểm tra nội dung file.

## Tham khảo

- Google-Drive-View-Only-PDF-Script-Downloader: ý tưởng chụp ảnh từng trang PDF.
- [jackpts/google-drive-restricted-video-downloader](https://github.com/jackpts/google-drive-restricted-video-downloader): ý tưởng thử lại kèm phiên đăng nhập và ghép luồng 1080p. Không sao chép mã.
