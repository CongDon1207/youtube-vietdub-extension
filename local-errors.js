function localStartError(reason, nativeError) {
  const errors = {
    native: 'Chrome Native Messaging failed.',
    registration: 'Chrome chưa kết nối được với trình khởi động. Nhấp đúp Setup-VietDub-AI.cmd trong thư mục tiện ích để thiết lập một lần.',
    permission: 'Hãy cấp quyền kết nối với máy này trong mục AI trên máy.',
    setup: 'Thiếu thành phần AI. Nhấp đúp Setup-VietDub-AI.cmd để hoàn tất thiết lập.',
    timeout: 'VietDub AI chưa phản hồi sau 45 giây. Kiểm tra lại hoặc mở VietDub-AI.cmd để xem lỗi.',
    failed: 'Không khởi động được VietDub AI. Mở VietDub-AI.cmd để xem lỗi.'
  };
  if (nativeError) {
    const detail = 'Chrome Native Messaging · ' + nativeError;
    return reason === 'registration' ? detail + ' ' + errors.registration : detail;
  }
  if (reason === 'launcher') return 'VietDub launcher · ' + errors.failed;
  return errors[reason] || errors.failed;
}
