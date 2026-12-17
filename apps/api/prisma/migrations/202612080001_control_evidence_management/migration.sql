BEGIN;

ALTER TABLE "compliance_controls"
  ADD COLUMN "evidenceModuleKey" VARCHAR(40),
  ADD COLUMN "evidenceDescription" VARCHAR(1000),
  ADD CONSTRAINT "compliance_controls_evidence_source_check" CHECK (
    ("evidenceModuleKey" IS NULL AND "evidenceDescription" IS NULL)
    OR (
      "evidenceModuleKey" IS NOT NULL
      AND "evidenceDescription" IS NOT NULL
      AND "evidenceModuleKey" IN ('assets', 'assignments', 'barcode', 'vendors', 'maintenance', 'settings', 'audit', 'disposals', 'discovery')
      AND "evidenceDescription" ~ '[^[:space:]]'
    )
  );

ALTER TABLE "compliance_documents"
  ADD COLUMN "controlLinksRevision" INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT "compliance_documents_control_links_revision_check" CHECK ("controlLinksRevision" > 0);

-- Transfer the previous built-in mappings once. Missing/deleted controls remain absent.
UPDATE "compliance_controls" AS control
SET "evidenceModuleKey" = source.module_key,
    "evidenceDescription" = source.description
FROM (VALUES
  ('A.5.9', 'assets', 'Danh mục tài sản đang quản lý.'),
  ('A.5.10', 'assignments', 'Biên bản bàn giao có cam kết sử dụng của người nhận.'),
  ('A.5.11', 'assignments', 'Phiếu thu hồi tài sản khi nhân sự nghỉ hoặc đổi vị trí.'),
  ('A.5.12', 'assets', 'Nhóm và phân loại tài sản.'),
  ('A.5.13', 'barcode', 'Nhãn mã vạch và QR dán trên tài sản.'),
  ('A.5.19', 'vendors', 'Hồ sơ nhà cung cấp và phiếu chấm điểm theo tiêu chí ISO.'),
  ('A.5.22', 'vendors', 'Kết quả đánh giá định kỳ và trạng thái hợp tác.'),
  ('A.5.24', 'maintenance', 'Quy trình tiếp nhận và phân loại sự cố.'),
  ('A.5.25', 'maintenance', 'Đánh giá và quyết định xử lý sự cố.'),
  ('A.5.26', 'maintenance', 'Hồ sơ ứng phó và khắc phục sự cố.'),
  ('A.5.27', 'maintenance', 'Nguyên nhân gốc, hành động phòng ngừa và bài học kinh nghiệm.'),
  ('A.5.30', 'settings', 'Nhật ký sao lưu và diễn tập khôi phục.'),
  ('A.5.33', 'audit', 'Nhật ký kiểm toán bất biến.'),
  ('A.6.8', 'maintenance', 'Kênh báo cáo sự kiện an toàn thông tin.'),
  ('A.7.13', 'maintenance', 'Phiếu bảo trì thiết bị.'),
  ('A.7.14', 'disposals', 'Hồ sơ thanh lý kèm xác minh xóa dữ liệu và phê duyệt.'),
  ('A.8.1', 'assets', 'Thiết bị đầu cuối và tình trạng sử dụng.'),
  ('A.8.15', 'audit', 'Nhật ký thao tác của người dùng.'),
  ('A.8.16', 'discovery', 'Giám sát thiết bị qua Endpoint Agent.')
) AS source(code, module_key, description)
WHERE control.code = source.code;

COMMIT;
