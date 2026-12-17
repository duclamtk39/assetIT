-- Frozen bootstrap metadata from annex-a.ts immediately before this migration.
-- Applied once by Prisma; application startup must never reseed the catalogue.
BEGIN;

-- Stop rather than invent a control or delete a legacy link. Risk codes remain free text.
DO $$
DECLARE
  known_codes text[] := ARRAY['A.5.1', 'A.5.2', 'A.5.3', 'A.5.4', 'A.5.5', 'A.5.6', 'A.5.7', 'A.5.8', 'A.5.9', 'A.5.10', 'A.5.11', 'A.5.12', 'A.5.13', 'A.5.14', 'A.5.15', 'A.5.16', 'A.5.17', 'A.5.18', 'A.5.19', 'A.5.20', 'A.5.21', 'A.5.22', 'A.5.23', 'A.5.24', 'A.5.25', 'A.5.26', 'A.5.27', 'A.5.28', 'A.5.29', 'A.5.30', 'A.5.31', 'A.5.32', 'A.5.33', 'A.5.34', 'A.5.35', 'A.5.36', 'A.5.37', 'A.6.1', 'A.6.2', 'A.6.3', 'A.6.4', 'A.6.5', 'A.6.6', 'A.6.7', 'A.6.8', 'A.7.1', 'A.7.2', 'A.7.3', 'A.7.4', 'A.7.5', 'A.7.6', 'A.7.7', 'A.7.8', 'A.7.9', 'A.7.10', 'A.7.11', 'A.7.12', 'A.7.13', 'A.7.14', 'A.8.1', 'A.8.2', 'A.8.3', 'A.8.4', 'A.8.5', 'A.8.6', 'A.8.7', 'A.8.8', 'A.8.9', 'A.8.10', 'A.8.11', 'A.8.12', 'A.8.13', 'A.8.14', 'A.8.15', 'A.8.16', 'A.8.17', 'A.8.18', 'A.8.19', 'A.8.20', 'A.8.21', 'A.8.22', 'A.8.23', 'A.8.24', 'A.8.25', 'A.8.26', 'A.8.27', 'A.8.28', 'A.8.29', 'A.8.30', 'A.8.31', 'A.8.32', 'A.8.33', 'A.8.34'];
  orphan_codes text;
BEGIN
  SELECT string_agg(source || ':' || code, ', ' ORDER BY source, code) INTO orphan_codes
  FROM (
    SELECT DISTINCT 'soa_entries' AS source, "controlCode" AS code FROM soa_entries
    WHERE NOT ("controlCode" = ANY(known_codes))
    UNION
    SELECT DISTINCT 'compliance_document_controls', "controlCode" FROM compliance_document_controls
    WHERE NOT ("controlCode" = ANY(known_codes))
  ) unknown;
  IF orphan_codes IS NOT NULL THEN
    RAISE EXCEPTION 'Control catalogue migration aborted: orphan linked codes: %', orphan_codes;
  END IF;
END $$;

CREATE TYPE "ComplianceControlTheme" AS ENUM ('ORGANIZATIONAL', 'PEOPLE', 'PHYSICAL', 'TECHNOLOGICAL');
CREATE TABLE "compliance_controls" (
  "id" UUID NOT NULL,
  "code" VARCHAR(80) NOT NULL,
  "theme" "ComplianceControlTheme" NOT NULL,
  "title" VARCHAR(250) NOT NULL,
  "titleVi" VARCHAR(250) NOT NULL,
  "sortOrder" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "compliance_controls_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compliance_controls_revision_check" CHECK ("revision" >= 1)
);
CREATE UNIQUE INDEX "compliance_controls_code_key" ON "compliance_controls"("code");
CREATE INDEX "compliance_controls_theme_sortOrder_idx" ON "compliance_controls"("theme", "sortOrder");

INSERT INTO "compliance_controls" ("id", "code", "theme", "title", "titleVi", "sortOrder", "updatedAt") VALUES
('3f4a9bbf-9395-4666-8776-472117b18ac4', 'A.5.1', 'ORGANIZATIONAL', 'Policies for information security', 'Chính sách an toàn thông tin', 0, CURRENT_TIMESTAMP),
('cf92e5f0-6c8d-417f-aea2-1f83d8e2ff5a', 'A.5.2', 'ORGANIZATIONAL', 'Information security roles and responsibilities', 'Vai trò và trách nhiệm an toàn thông tin', 1, CURRENT_TIMESTAMP),
('5e0fe424-c80d-491d-8286-0898dffa6c19', 'A.5.3', 'ORGANIZATIONAL', 'Segregation of duties', 'Phân tách trách nhiệm', 2, CURRENT_TIMESTAMP),
('977086a5-0979-4698-9f96-43fbe8e659ee', 'A.5.4', 'ORGANIZATIONAL', 'Management responsibilities', 'Trách nhiệm của lãnh đạo', 3, CURRENT_TIMESTAMP),
('497d3d2a-c6a7-4907-884b-f8bd3d3ebffb', 'A.5.5', 'ORGANIZATIONAL', 'Contact with authorities', 'Liên hệ với cơ quan chức năng', 4, CURRENT_TIMESTAMP),
('1d84ea0b-e2ba-4adf-b28e-0931ba6e7473', 'A.5.6', 'ORGANIZATIONAL', 'Contact with special interest groups', 'Liên hệ với các nhóm chuyên môn', 5, CURRENT_TIMESTAMP),
('cb4652a8-a9f5-4f89-9383-b3369d0d27e3', 'A.5.7', 'ORGANIZATIONAL', 'Threat intelligence', 'Thông tin tình báo về mối đe dọa', 6, CURRENT_TIMESTAMP),
('2b54f2cc-2938-430f-964e-71ce0011a93f', 'A.5.8', 'ORGANIZATIONAL', 'Information security in project management', 'An toàn thông tin trong quản lý dự án', 7, CURRENT_TIMESTAMP),
('90ae09ad-1d7d-43ee-9cc6-f43b347204f2', 'A.5.9', 'ORGANIZATIONAL', 'Inventory of information and other associated assets', 'Kiểm kê thông tin và các tài sản liên quan', 8, CURRENT_TIMESTAMP),
('12071f7c-fc00-41cb-820a-a2bdffe53d37', 'A.5.10', 'ORGANIZATIONAL', 'Acceptable use of information and other associated assets', 'Sử dụng hợp lệ thông tin và các tài sản liên quan', 9, CURRENT_TIMESTAMP),
('a60024c1-7ef0-4b1b-8f57-3abc274951d2', 'A.5.11', 'ORGANIZATIONAL', 'Return of assets', 'Thu hồi tài sản', 10, CURRENT_TIMESTAMP),
('a67c708c-9987-4516-8137-ef89e22a719b', 'A.5.12', 'ORGANIZATIONAL', 'Classification of information', 'Phân loại thông tin', 11, CURRENT_TIMESTAMP),
('6dd8a187-de55-49c2-8ef5-a89e9009e5fe', 'A.5.13', 'ORGANIZATIONAL', 'Labelling of information', 'Gán nhãn thông tin', 12, CURRENT_TIMESTAMP),
('50352e5e-d504-42ff-97fa-23f3a8df0e42', 'A.5.14', 'ORGANIZATIONAL', 'Information transfer', 'Truyền đưa thông tin', 13, CURRENT_TIMESTAMP),
('3a981bf2-c6d7-49cd-86e5-91e0ffb9e6f9', 'A.5.15', 'ORGANIZATIONAL', 'Access control', 'Kiểm soát truy cập', 14, CURRENT_TIMESTAMP),
('5d5b0945-0a99-46b3-9e9c-8ce80cf22540', 'A.5.16', 'ORGANIZATIONAL', 'Identity management', 'Quản lý định danh', 15, CURRENT_TIMESTAMP),
('b0d1a1f8-092c-43ac-ba90-0a86dfe31d3b', 'A.5.17', 'ORGANIZATIONAL', 'Authentication information', 'Thông tin xác thực', 16, CURRENT_TIMESTAMP),
('6fe70c5b-e129-4ddc-95f1-a6f0b211b7c7', 'A.5.18', 'ORGANIZATIONAL', 'Access rights', 'Quyền truy cập', 17, CURRENT_TIMESTAMP),
('411e5035-4bc1-4bc8-b714-f147d03d651c', 'A.5.19', 'ORGANIZATIONAL', 'Information security in supplier relationships', 'An toàn thông tin trong quan hệ nhà cung cấp', 18, CURRENT_TIMESTAMP),
('2966e8cb-daab-4088-a12a-2b1a93317c64', 'A.5.20', 'ORGANIZATIONAL', 'Addressing information security within supplier agreements', 'Quy định an toàn thông tin trong thỏa thuận với nhà cung cấp', 19, CURRENT_TIMESTAMP),
('c80147b4-811f-49b7-82bf-204017e87624', 'A.5.21', 'ORGANIZATIONAL', 'Managing information security in the ICT supply chain', 'Quản lý an toàn thông tin trong chuỗi cung ứng CNTT', 20, CURRENT_TIMESTAMP),
('5d46fd22-b32c-41f7-9231-96a8d22ebb59', 'A.5.22', 'ORGANIZATIONAL', 'Monitoring, review and change management of supplier services', 'Giám sát, soát xét và quản lý thay đổi dịch vụ nhà cung cấp', 21, CURRENT_TIMESTAMP),
('8c8e3ecf-1c7a-44c2-a316-c1391fc3973f', 'A.5.23', 'ORGANIZATIONAL', 'Information security for use of cloud services', 'An toàn thông tin khi sử dụng dịch vụ đám mây', 22, CURRENT_TIMESTAMP),
('d08d68ea-0025-4c56-9d2d-fcdce53efcf2', 'A.5.24', 'ORGANIZATIONAL', 'Information security incident management planning and preparation', 'Hoạch định và chuẩn bị quản lý sự cố an toàn thông tin', 23, CURRENT_TIMESTAMP),
('b502aaad-a04c-47e2-87b8-583d66e6df39', 'A.5.25', 'ORGANIZATIONAL', 'Assessment and decision on information security events', 'Đánh giá và quyết định về sự kiện an toàn thông tin', 24, CURRENT_TIMESTAMP),
('a97a90ff-5eea-4a30-92fc-55bae6bcb61b', 'A.5.26', 'ORGANIZATIONAL', 'Response to information security incidents', 'Ứng phó sự cố an toàn thông tin', 25, CURRENT_TIMESTAMP),
('fd495303-61dc-4d06-a49a-4677cb844ec4', 'A.5.27', 'ORGANIZATIONAL', 'Learning from information security incidents', 'Rút kinh nghiệm từ sự cố an toàn thông tin', 26, CURRENT_TIMESTAMP),
('8f7e94f1-836e-4fe8-9cad-80015fdb1470', 'A.5.28', 'ORGANIZATIONAL', 'Collection of evidence', 'Thu thập bằng chứng', 27, CURRENT_TIMESTAMP),
('ee83c168-6f9d-42b4-9a38-1f8f660cfbe1', 'A.5.29', 'ORGANIZATIONAL', 'Information security during disruption', 'An toàn thông tin trong thời gian gián đoạn', 28, CURRENT_TIMESTAMP),
('0dcce90e-810b-482d-b7b1-5eb0a8316d2e', 'A.5.30', 'ORGANIZATIONAL', 'ICT readiness for business continuity', 'Mức sẵn sàng CNTT cho liên tục kinh doanh', 29, CURRENT_TIMESTAMP),
('3aecc8b1-dc38-4b27-a818-3dcc47273476', 'A.5.31', 'ORGANIZATIONAL', 'Legal, statutory, regulatory and contractual requirements', 'Yêu cầu pháp lý, luật định, chế định và hợp đồng', 30, CURRENT_TIMESTAMP),
('ca9f7162-4b4a-4f20-b347-e13c5822cbf3', 'A.5.32', 'ORGANIZATIONAL', 'Intellectual property rights', 'Quyền sở hữu trí tuệ', 31, CURRENT_TIMESTAMP),
('6acd98f4-6156-48c8-8ddc-26d170d345c7', 'A.5.33', 'ORGANIZATIONAL', 'Protection of records', 'Bảo vệ hồ sơ', 32, CURRENT_TIMESTAMP),
('c955f580-610b-4a60-8056-b35706d03339', 'A.5.34', 'ORGANIZATIONAL', 'Privacy and protection of personal identifiable information (PII)', 'Quyền riêng tư và bảo vệ dữ liệu cá nhân', 33, CURRENT_TIMESTAMP),
('6ea4ebf0-51b3-490c-bace-6cb170ec4650', 'A.5.35', 'ORGANIZATIONAL', 'Independent review of information security', 'Soát xét độc lập về an toàn thông tin', 34, CURRENT_TIMESTAMP),
('6d417748-1d80-42cc-8cae-badbb1c0d54e', 'A.5.36', 'ORGANIZATIONAL', 'Compliance with policies, rules and standards for information security', 'Tuân thủ chính sách, quy tắc và tiêu chuẩn an toàn thông tin', 35, CURRENT_TIMESTAMP),
('40b68347-2a3f-4af7-9dc7-c14f36698878', 'A.5.37', 'ORGANIZATIONAL', 'Documented operating procedures', 'Quy trình vận hành dạng văn bản', 36, CURRENT_TIMESTAMP),
('7b3c0612-03dc-4d72-904e-0510eaea9f38', 'A.6.1', 'PEOPLE', 'Screening', 'Thẩm tra nhân sự', 37, CURRENT_TIMESTAMP),
('e50d42c0-b8c0-45ab-b7bb-55bd460e46f1', 'A.6.2', 'PEOPLE', 'Terms and conditions of employment', 'Điều khoản và điều kiện lao động', 38, CURRENT_TIMESTAMP),
('38baf687-5a5b-4c2f-9e81-336d62d1720a', 'A.6.3', 'PEOPLE', 'Information security awareness, education and training', 'Nhận thức, giáo dục và đào tạo về an toàn thông tin', 39, CURRENT_TIMESTAMP),
('89c24620-b903-4571-870a-75df73d98df4', 'A.6.4', 'PEOPLE', 'Disciplinary process', 'Quy trình kỷ luật', 40, CURRENT_TIMESTAMP),
('a59f348c-55ad-4b0b-9e28-faaef923e94e', 'A.6.5', 'PEOPLE', 'Responsibilities after termination or change of employment', 'Trách nhiệm sau khi chấm dứt hoặc thay đổi công việc', 41, CURRENT_TIMESTAMP),
('2b405786-6c2a-49e6-9cde-b654e9385067', 'A.6.6', 'PEOPLE', 'Confidentiality or non-disclosure agreements', 'Thỏa thuận bảo mật thông tin', 42, CURRENT_TIMESTAMP),
('d8639542-5c9c-4be9-8970-ccb0957ac1cb', 'A.6.7', 'PEOPLE', 'Remote working', 'Làm việc từ xa', 43, CURRENT_TIMESTAMP),
('c055e5e7-3389-4a7e-9d51-75ec25b1a9d6', 'A.6.8', 'PEOPLE', 'Information security event reporting', 'Báo cáo sự kiện an toàn thông tin', 44, CURRENT_TIMESTAMP),
('36e60851-a619-4b4f-84d5-e4bee1d1264b', 'A.7.1', 'PHYSICAL', 'Physical security perimeters', 'Vành đai an ninh vật lý', 45, CURRENT_TIMESTAMP),
('cfbe385f-cce4-4fa7-a3e4-f0363bf206d7', 'A.7.2', 'PHYSICAL', 'Physical entry', 'Kiểm soát ra vào', 46, CURRENT_TIMESTAMP),
('efcd4ce2-94a0-4e36-9c2e-2e4defa0a959', 'A.7.3', 'PHYSICAL', 'Securing offices, rooms and facilities', 'Bảo vệ văn phòng, phòng làm việc và cơ sở vật chất', 47, CURRENT_TIMESTAMP),
('1049d486-4322-403d-b02f-3c6715fedb9d', 'A.7.4', 'PHYSICAL', 'Physical security monitoring', 'Giám sát an ninh vật lý', 48, CURRENT_TIMESTAMP),
('bc716cd8-c87d-41bb-b5cb-541cede48465', 'A.7.5', 'PHYSICAL', 'Protecting against physical and environmental threats', 'Bảo vệ trước mối đe dọa vật lý và môi trường', 49, CURRENT_TIMESTAMP),
('f65ca2ad-79bc-4696-9beb-da2bbe5f3128', 'A.7.6', 'PHYSICAL', 'Working in secure areas', 'Làm việc trong khu vực an toàn', 50, CURRENT_TIMESTAMP),
('a4b7dd3b-1247-4cad-bce8-7055992450b4', 'A.7.7', 'PHYSICAL', 'Clear desk and clear screen', 'Bàn làm việc sạch và màn hình sạch', 51, CURRENT_TIMESTAMP),
('2beb68c7-7d60-4c69-b990-124a31ef6ee3', 'A.7.8', 'PHYSICAL', 'Equipment siting and protection', 'Bố trí và bảo vệ thiết bị', 52, CURRENT_TIMESTAMP),
('86e706b8-95d2-46be-acc8-f06416ab9034', 'A.7.9', 'PHYSICAL', 'Security of assets off-premises', 'An toàn tài sản mang ra ngoài trụ sở', 53, CURRENT_TIMESTAMP),
('1ac9ebfc-cea7-4526-a26a-e3c6796726e0', 'A.7.10', 'PHYSICAL', 'Storage media', 'Phương tiện lưu trữ', 54, CURRENT_TIMESTAMP),
('2b4f3044-ec01-4d76-bc83-59142b721ee0', 'A.7.11', 'PHYSICAL', 'Supporting utilities', 'Hạ tầng phụ trợ', 55, CURRENT_TIMESTAMP),
('56e99d7f-ff9b-4103-a4bc-5427a48bf400', 'A.7.12', 'PHYSICAL', 'Cabling security', 'An toàn hệ thống cáp', 56, CURRENT_TIMESTAMP),
('48f1847a-75be-4723-b84d-cd3357556022', 'A.7.13', 'PHYSICAL', 'Equipment maintenance', 'Bảo trì thiết bị', 57, CURRENT_TIMESTAMP),
('9e5ac152-e054-4b84-bd0e-b44a3be14801', 'A.7.14', 'PHYSICAL', 'Secure disposal or re-use of equipment', 'Thanh lý hoặc tái sử dụng thiết bị an toàn', 58, CURRENT_TIMESTAMP),
('8b7af56c-318b-4877-a6f0-61d8f39ec6ac', 'A.8.1', 'TECHNOLOGICAL', 'User endpoint devices', 'Thiết bị đầu cuối người dùng', 59, CURRENT_TIMESTAMP),
('0404fefa-8f71-493f-81ba-241b6dab640e', 'A.8.2', 'TECHNOLOGICAL', 'Privileged access rights', 'Quyền truy cập đặc quyền', 60, CURRENT_TIMESTAMP),
('cd1b2ad5-0481-4fc8-ba20-a2742ad0ada6', 'A.8.3', 'TECHNOLOGICAL', 'Information access restriction', 'Hạn chế truy cập thông tin', 61, CURRENT_TIMESTAMP),
('c2f7b35f-20fd-4290-9bda-ca0571024d40', 'A.8.4', 'TECHNOLOGICAL', 'Access to source code', 'Truy cập mã nguồn', 62, CURRENT_TIMESTAMP),
('d9cca169-24da-47ba-baf4-d54ff2ef2fbb', 'A.8.5', 'TECHNOLOGICAL', 'Secure authentication', 'Xác thực an toàn', 63, CURRENT_TIMESTAMP),
('c181770b-e5d9-4bbb-bc82-e7704b205330', 'A.8.6', 'TECHNOLOGICAL', 'Capacity management', 'Quản lý năng lực', 64, CURRENT_TIMESTAMP),
('89a1652d-163a-47c2-9c77-88dddf7acbe7', 'A.8.7', 'TECHNOLOGICAL', 'Protection against malware', 'Phòng chống mã độc', 65, CURRENT_TIMESTAMP),
('e15d69c9-f7c9-452f-9ef1-3c1d0eb5e772', 'A.8.8', 'TECHNOLOGICAL', 'Management of technical vulnerabilities', 'Quản lý lỗ hổng kỹ thuật', 66, CURRENT_TIMESTAMP),
('2a1eabbe-df31-4c7e-b7e0-e718713e13f4', 'A.8.9', 'TECHNOLOGICAL', 'Configuration management', 'Quản lý cấu hình', 67, CURRENT_TIMESTAMP),
('c38c3e76-211e-4782-b29d-f7e8b50f39a2', 'A.8.10', 'TECHNOLOGICAL', 'Information deletion', 'Xóa thông tin', 68, CURRENT_TIMESTAMP),
('4f6481f7-0795-4ef6-a720-c6941467a7f5', 'A.8.11', 'TECHNOLOGICAL', 'Data masking', 'Che giấu dữ liệu', 69, CURRENT_TIMESTAMP),
('74429ff3-2baf-4277-8a96-6c4cb43f29b4', 'A.8.12', 'TECHNOLOGICAL', 'Data leakage prevention', 'Ngăn ngừa rò rỉ dữ liệu', 70, CURRENT_TIMESTAMP),
('2d4e071c-a023-4922-bf78-a43ef86cd9db', 'A.8.13', 'TECHNOLOGICAL', 'Information backup', 'Sao lưu thông tin', 71, CURRENT_TIMESTAMP),
('52cd3729-547b-48dd-ba0d-81882c7ee8b1', 'A.8.14', 'TECHNOLOGICAL', 'Redundancy of information processing facilities', 'Dự phòng cơ sở xử lý thông tin', 72, CURRENT_TIMESTAMP),
('5d66c088-4b26-48d7-b637-43cff4ab6866', 'A.8.15', 'TECHNOLOGICAL', 'Logging', 'Ghi nhật ký', 73, CURRENT_TIMESTAMP),
('9741c759-3bd4-4450-8a4e-d79e1a5b7b65', 'A.8.16', 'TECHNOLOGICAL', 'Monitoring activities', 'Hoạt động giám sát', 74, CURRENT_TIMESTAMP),
('c145479c-138d-4fa6-be30-c18672a81b51', 'A.8.17', 'TECHNOLOGICAL', 'Clock synchronization', 'Đồng bộ thời gian', 75, CURRENT_TIMESTAMP),
('8a183e31-5102-407c-a608-70c702cee367', 'A.8.18', 'TECHNOLOGICAL', 'Use of privileged utility programs', 'Sử dụng tiện ích đặc quyền', 76, CURRENT_TIMESTAMP),
('a3f0bddf-62d2-4ca7-951b-1cf08f2fb02d', 'A.8.19', 'TECHNOLOGICAL', 'Installation of software on operational systems', 'Cài đặt phần mềm trên hệ thống vận hành', 77, CURRENT_TIMESTAMP),
('a9fb1feb-0c87-4f7d-bd0a-5a85a0c724d3', 'A.8.20', 'TECHNOLOGICAL', 'Networks security', 'An toàn mạng', 78, CURRENT_TIMESTAMP),
('3eefa1b1-c694-416d-9d2e-a316f39a90ea', 'A.8.21', 'TECHNOLOGICAL', 'Security of network services', 'An toàn dịch vụ mạng', 79, CURRENT_TIMESTAMP),
('aa4e4d08-c299-4f97-a1b1-c435b58958ea', 'A.8.22', 'TECHNOLOGICAL', 'Segregation of networks', 'Phân tách mạng', 80, CURRENT_TIMESTAMP),
('da1e01d8-625d-4abd-b3d2-263e348b0dbf', 'A.8.23', 'TECHNOLOGICAL', 'Web filtering', 'Lọc truy cập web', 81, CURRENT_TIMESTAMP),
('b7bc17cf-c05a-48ae-844d-7226bfb92418', 'A.8.24', 'TECHNOLOGICAL', 'Use of cryptography', 'Sử dụng mật mã', 82, CURRENT_TIMESTAMP),
('393b9042-4cdb-49d5-acca-a7cdafdff80c', 'A.8.25', 'TECHNOLOGICAL', 'Secure development life cycle', 'Vòng đời phát triển an toàn', 83, CURRENT_TIMESTAMP),
('bc90f8ee-7dc9-4906-9bc8-e3c4ce9e93c3', 'A.8.26', 'TECHNOLOGICAL', 'Application security requirements', 'Yêu cầu an toàn cho ứng dụng', 84, CURRENT_TIMESTAMP),
('cc7d05ec-b7fa-4315-be29-ad5b5c0627de', 'A.8.27', 'TECHNOLOGICAL', 'Secure system architecture and engineering principles', 'Nguyên tắc kiến trúc và kỹ thuật hệ thống an toàn', 85, CURRENT_TIMESTAMP),
('01a9db75-e270-4999-a6c7-d368d9f1c386', 'A.8.28', 'TECHNOLOGICAL', 'Secure coding', 'Lập trình an toàn', 86, CURRENT_TIMESTAMP),
('3f171350-fee1-46db-8e3e-4e788caf3356', 'A.8.29', 'TECHNOLOGICAL', 'Security testing in development and acceptance', 'Kiểm thử an toàn trong phát triển và nghiệm thu', 87, CURRENT_TIMESTAMP),
('f08b054b-6a66-40b0-9060-daff8740fb47', 'A.8.30', 'TECHNOLOGICAL', 'Outsourced development', 'Phát triển thuê ngoài', 88, CURRENT_TIMESTAMP),
('2efb1ea5-753f-4e11-b8f9-6fb52028fecf', 'A.8.31', 'TECHNOLOGICAL', 'Separation of development, test and production environments', 'Tách biệt môi trường phát triển, kiểm thử và vận hành', 89, CURRENT_TIMESTAMP),
('ac8b743f-e03c-4832-9aea-9dff38731fa0', 'A.8.32', 'TECHNOLOGICAL', 'Change management', 'Quản lý thay đổi', 90, CURRENT_TIMESTAMP),
('a987ab47-8ac3-4580-861c-9053c46f8cb7', 'A.8.33', 'TECHNOLOGICAL', 'Test information', 'Thông tin dùng để kiểm thử', 91, CURRENT_TIMESTAMP),
('39ef67c9-128c-4577-9c8b-37d0555bb763', 'A.8.34', 'TECHNOLOGICAL', 'Protection of information systems during audit testing', 'Bảo vệ hệ thống thông tin khi kiểm thử đánh giá', 92, CURRENT_TIMESTAMP);

ALTER TABLE "soa_entries" ALTER COLUMN "controlCode" TYPE VARCHAR(80);
ALTER TABLE "compliance_document_controls" ALTER COLUMN "controlCode" TYPE VARCHAR(80);
ALTER TABLE "soa_versions" ADD COLUMN "catalogueSnapshot" JSONB;
ALTER TABLE "compliance_documents" ADD COLUMN "catalogueSnapshot" JSONB;
CREATE INDEX "risk_controls_controlCode_idx" ON "risk_controls"("controlCode");

-- The old application did not retain earlier catalogue metadata. Provenance truthfully
-- identifies this static pre-migration source and the actual backfill transaction time.
UPDATE "soa_versions" SET "catalogueSnapshot" = jsonb_build_object(
  'version', 1, 'provenance', jsonb_build_object('source', 'MIGRATION_STATIC_20261205', 'capturedAt', to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  'themes', '[{"key":"ORGANIZATIONAL","clause":"A.5","name":"Organizational controls","nameVi":"Kiểm soát về tổ chức"},{"key":"PEOPLE","clause":"A.6","name":"People controls","nameVi":"Kiểm soát về con người"},{"key":"PHYSICAL","clause":"A.7","name":"Physical controls","nameVi":"Kiểm soát về vật lý"},{"key":"TECHNOLOGICAL","clause":"A.8","name":"Technological controls","nameVi":"Kiểm soát về công nghệ"}]'::jsonb,
  'controls', (SELECT jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'theme', c.theme, 'title', c.title, 'titleVi', c."titleVi", 'sortOrder', c."sortOrder", 'revision', c.revision) ORDER BY c."sortOrder", c.code) FROM compliance_controls c)
) WHERE status IN ('ISSUED', 'SUPERSEDED');

UPDATE "compliance_documents" d SET "catalogueSnapshot" = jsonb_build_object(
  'version', 1, 'provenance', jsonb_build_object('source', 'MIGRATION_STATIC_20261205', 'capturedAt', to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  'themes', '[{"key":"ORGANIZATIONAL","clause":"A.5","name":"Organizational controls","nameVi":"Kiểm soát về tổ chức"},{"key":"PEOPLE","clause":"A.6","name":"People controls","nameVi":"Kiểm soát về con người"},{"key":"PHYSICAL","clause":"A.7","name":"Physical controls","nameVi":"Kiểm soát về vật lý"},{"key":"TECHNOLOGICAL","clause":"A.8","name":"Technological controls","nameVi":"Kiểm soát về công nghệ"}]'::jsonb,
  'controls', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'theme', c.theme, 'title', c.title, 'titleVi', c."titleVi", 'sortOrder', c."sortOrder", 'revision', c.revision) ORDER BY c."sortOrder", c.code)
    FROM compliance_document_controls link JOIN compliance_controls c ON c.code = link."controlCode"
    WHERE link."documentId" = d.id
  ), '[]'::jsonb)
) WHERE d.status <> 'DRAFT';

ALTER TABLE "soa_versions" ADD CONSTRAINT "soa_versions_catalogueSnapshot_check"
  CHECK (status = 'DRAFT' OR "catalogueSnapshot" IS NOT NULL);
ALTER TABLE "compliance_documents" ADD CONSTRAINT "compliance_documents_catalogueSnapshot_check"
  CHECK (status = 'DRAFT' OR "catalogueSnapshot" IS NOT NULL);
ALTER TABLE "soa_entries" ADD CONSTRAINT "soa_entries_controlCode_fkey"
  FOREIGN KEY ("controlCode") REFERENCES "compliance_controls"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "compliance_document_controls" ADD CONSTRAINT "compliance_document_controls_controlCode_fkey"
  FOREIGN KEY ("controlCode") REFERENCES "compliance_controls"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
