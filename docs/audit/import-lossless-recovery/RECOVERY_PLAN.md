# Non-Destructive Import Recovery Plan — `METEOROLOGY` (`898 -> 900`) & `AIR LAW` (`493 -> 500`)

> **Safety Attestation:** Zero automated writes or mutations were executed against live Supabase (`cuoaifyupfmkstqhcjwy`). All findings below were verified via read-only `SELECT` inspection and deterministic in-memory reproduction against the exact user source files.

---

## 1. Root-Cause & Multiplicity Summary

| Dataset | Source File (`byteLength` / `SHA-256`) | Source Count | Preview Warnings | Persisted in DB | Silently Skipped | Why Skipped |
| --- | --- | ---: | --- | ---: | ---: | --- |
| **METEOROLOGY** | `METEOROLOGY_900_StudyHub.txt`<br>`201,892` B (`5,401` lines)<br>`78a152d77cf33803dcef1ce64b0478a05e44bfb396c725b1a653a494cd5cb6b7` | **900** (`900` valid, `0` errors) | **66** duplicate warnings (`2` Pass-1 `DUPLICATE_QUESTION_IN_BATCH` + `64` Pass-3 `NEAR_DUPLICATE_QUESTION` across `45` groups) | **898** | **2** (`#535`, `#893`) | Deployed pre-fix `ImportWizard` defaulted hidden `duplicatePolicy` to `"skip"`. Commit ignored all `64` near-duplicates (distinct fingerprints) and dropped the `2` sorted-option fingerprint collisions: `#535` (Chunk 1 intra-batch vs `#530`) and `#893` (Chunk 1 cross-chunk `existingMap` vs `#37` committed in Chunk 0). Both `#535` and `#893` actually had **shuffled option orders** relative to `#530` and `#37`. |
| **AIR LAW** | `AIRLAW_500_StudyHub.txt`<br>`164,154` B (`3,000` lines)<br>`77048c8262a1ad45eee2aa354b5980ce9300ea14731464989c6df66b9f939d9a` | **500** (`500` valid, `0` errors) | **25** total warnings (`7` Pass-1 `DUPLICATE_QUESTION_IN_BATCH` + `17` Pass-3 `NEAR_DUPLICATE_QUESTION` across `22` groups + `1` `DUPLICATE_OPTIONS` on `#148`) | **493** | **7** (`#85`, `#456`, `#457`, `#458`, `#459`, `#460`, `#462`) | Deployed pre-fix `ImportWizard` sent `duplicatePolicy: "skip"`. Commit inserted all `17` near-duplicates and silently dropped the `7` verbatim intra-batch duplicates (`2` occurrences in source file vs `1` in DB). |

- **Persisted Row Integrity:** Across all `898` persisted METEOROLOGY rows and `493` persisted AIR LAW rows, **`0` rows** have any prompt, option-order, or correct-answer mismatch against the source files. In AIR LAW (`b20f26fa-0cd5-4e53-8ced-aaf28b5a5c47`), questions `#323`, `#430`, and `#434` are present in the database with their three manually attached Annex figures (`cau_323`, `cau_430`, `cau_434`) intact.

---

## 2. Affected Live Study Sets (`public.study_sets`)

### A. `METEOROLOGY` (`898 / 900` — Missing `#535` and `#893`)

| `study_set_id` | `owner_id` | `import_job_id` | Source Format Recorded | Created At (UTC) | Current `question_count` | Kept Anchor DB ID for `#37` (`pos 36`) | Kept Anchor DB ID for `#530` (`pos 529`) |
| --- | --- | --- | --- | --- | ---: | --- | --- |
| `c21cf863-b32b-42f5-b95b-46b7e2cf0755` | `dbf24607-4ae0-44e5-91a6-a33fa584414c` | `a45a46e4-e124-418e-b960-b22e30a12d7a` | `eduquiz_txt` (`201,892` B) | `2026-12-03T12:42:06Z` | **898** | `4fa7f84d-7722-4938-a653-1d516b8730d9` | `bcb60655-aa55-4644-8da8-7b6c9737a38f` |
| `9f0537fd-ad66-4d45-9a14-e14ffa6f9ea4` | `a1d0cbca-f030-4bdc-a692-1d603b0e81f4` | `01184963-cb8c-4f74-b4a7-9c2721314c8e` | `eduquiz_txt` (`201,892` B) | `2026-12-03T05:45:11Z` | **898** | `574cad94-9b4b-4827-9641-c48fbeee4b6d` | `b3d9a1bb-5eda-4451-84df-8334438c06ee` |
| `f543a185-856e-447e-944f-8538b3feb566` | `a1d0cbca-f030-4bdc-a692-1d603b0e81f4` | `043df786-6012-4a92-8a8f-c51376fd7def` | `eduquiz_txt` (`201,892` B) | `2026-12-03T05:41:23Z` | **898** | `d41ede68-7679-4f28-ba52-5f158e7c8ad2` | `475e9815-8f17-4f53-8d57-7ade9bd294bf` |
| `236a9e81-042f-4c77-8f6c-dd6770ea0e2b` | `a1d0cbca-f030-4bdc-a692-1d603b0e81f4` | `6dfc3e60-0bbf-4ffb-81a4-0edb06822f7d` | `docx_ooxml` (`METEOROLOGY_900_StudyHub.docx`, `134,618` B) | `2026-12-03T05:25:47Z` | **898** | `21eb5bfe-74ce-4e98-a34f-3a7aca6f5c8e` | `e615257e-aa53-481c-b12e-9aa311424d76` |
| `f3893df8-aee7-4c23-a08a-e1534a186985` | `a1d0cbca-f030-4bdc-a692-1d603b0e81f4` | `f77f27fe-821f-4108-bcd6-6799853b818b` | `docx_ooxml` (10-file batch, `287,398` B) | `2026-12-03T05:03:35Z` | **898** | `62c5c330-03ff-410e-923b-9fc971d2e141` | `7bd3f986-cc45-4902-9ea1-5bf131017c48` |

### B. `AIRLAW` (`493 / 500` — Missing `#85`, `#456`, `#457`, `#458`, `#459`, `#460`, `#462`)

| `study_set_id` | `owner_id` | `import_job_id` | Source Format Recorded | Created At (UTC) | Current `question_count` |
| --- | --- | --- | --- | --- | ---: |
| `b20f26fa-0cd5-4e53-8ced-aaf28b5a5c47` | `a1d0cbca-f030-4bdc-a692-1d603b0e81f4` | `fbad8a72-959c-4b44-8096-178d864c2085` | `eduquiz_txt` (`164,154` B) | `2026-12-03T05:52:59Z` | **493** |

---

## 3. Complete Manifest of Missing Questions

### A. `METEOROLOGY` — Exact 2 Missing Questions (`METEOROLOGY_missing_2_StudyHub.txt`)

- **Supplementary File:** `docs/audit/import-lossless-recovery/METEOROLOGY_missing_2_StudyHub.txt` (`221` bytes, SHA-256 `394c5d511faf4a10ce22de86807a7e838a9c7982d5265130369e726892acd596`, parser verified `2 / 2` valid, `0` errors).

1. **Source `#535` (Lines `3205–3209` in `METEOROLOGY_900_StudyHub.txt`)**
   - **Multiplicity:** `2` in source file (`#530`, `#535`) vs `1` in DB (`#530` kept; note `#530` had option order `A. In December. | B. In October. | C. In March. | *D. In June`).
   - **Prompt:** `In which month does the humid monsoon in India start?`
   - **Exact Options & Correct Answer (`#535`):**
     - `A. In October.`
     - **`*B. In June`** *(Correct)*
     - `C. In December.`
     - `D. In March.`

2. **Source `#893` (Lines `5353–5357` in `METEOROLOGY_900_StudyHub.txt`)**
   - **Multiplicity:** `2` in source file (`#37`, `#893`) vs `1` in DB (`#37` kept; note `#37` had option order `A. 850 hPa | *B. 700 hPa. | C. 300 hPa | D. 500 hPa`).
   - **Prompt:** `Which constant pressure chart is standard for FL 100?`
   - **Exact Options & Correct Answer (`#893`):**
     - `A. 300 hPa`
     - **`*B. 700 hPa.`** *(Correct)*
     - `C. 500 hPa`
     - `D. 850 hPa`

---

### B. `AIR LAW` — Exact 7 Missing Questions (`AIRLAW_missing_7_StudyHub.txt`)

- **Supplementary File:** `docs/audit/import-lossless-recovery/AIRLAW_missing_7_StudyHub.txt` (`1,612` bytes, SHA-256 `dd50bbca04738308db0a8d5920cc539db0afcfa9e2087dcd174c4f1215a6e500`, parser verified `7 / 7` valid, `0` errors).

| # | Missing Source `#` (Lines) | File vs DB Multiplicity | Collided With Anchor `#` -> DB `question.id` (`position`) | Prompt | Options & Marked Correct Answer (`*`) |
| ---: | --- | --- | --- | --- | --- |
| 1 | **`#85`** (`505–509`) | `2` (`#52`, `#85`) vs `1` | `#52` (`307–311`) -> `0d533155-59d4-4fbe-97c1-aeb0e894b746` (`pos 51`) | `An aircraft equipped with SSR transponder which is intercepted by another aircraft shall immediately, unless otherwise instructed by the appropriate air traffic service unit, select Mode A:` | `A. Code 7000` \| **`*B. Code 7700`** \| `C. Code 7500` \| `D. Code 7600` |
| 2 | **`#456`** (`2731–2735`) | `2` (`#382`, `#456`) vs `1` | `#382` (`2287–2291`) -> `6fe05bdc-7954-4851-bc21-7494956b0958` (`pos 380`) | `When displayed in the signal area or at the end of the runway strip in use, a right-hand arrow of conspicuous colour indicates…?` | `A. that 180 degree turns on the runway for backtrack have to be made to the right.` \| `B. that standard turns in the circuit have to be made to the left, gliders have to make the turns to the right.` \| **`*C. that turns are to be made to the right before landing and after take- off.`** \| `D. the position of the Aerodrome Reference Point.` |
| 3 | **`#457`** (`2737–2741`) | `2` (`#385`, `#457`) vs `1` | `#385` (`2305–2309`) -> `5f2f4633-64b7-4675-8a77-87cab30d4235` (`pos 383`) | `Visual aids for navigation & Runway threshold Lights. The colour of the fixed, unidirectional runway threshold and wing bar lights shall be...?` | `A. yellow.` \| `B. white.` \| **`*C. green.`** \| `D. flashing white.` |
| 4 | **`#458`** (`2743–2747`) | `2` (`#386`, `#458`) vs `1` | `#386` (`2311–2315`) -> `d9a13087-d24b-479a-a7d9-c9e7d41edf2c` (`pos 384`) | `What colour are runway markings?` | `A. Blue.` \| **`*B. White.`** \| `C. Red.` \| `D. Yellow.` |
| 5 | **`#459`** (`2749–2753`) | `2` (`#387`, `#459`) vs `1` | `#387` (`2317–2321`) -> `fed95541-a937-4b29-af56-02a28134b68c` (`pos 385`) | `The surface before a runway threshold is paved and exceeds 60 m in length. It is NOT suitable for the normal movement of aircraft. What should the entire length before the threshold be marked with?` | `A. Chequered flags` \| `B. Arrows` \| **`*C. Chevrons`** \| `D. Crosses` |
| 6 | **`#460`** (`2755–2759`) | `2` (`#388`, `#460`) vs `1` | `#388` (`2323–2327`) -> `fa5e385c-4b7c-4828-afef-7e702eb94777` (`pos 386`) | `Visual aids for navigation & Runway End Lights. The colour of the fixed, unidirectional Runway End Lights shall be…?` | `A. green.` \| `B. yellow.` \| **`*C. red.`** \| `D. white.` |
| 7 | **`#462`** (`2767–2771`) | `2` (`#393`, `#462`) vs `1` | `#393` (`2353–2357`) -> `ed9e62fb-d15e-4e77-a52b-99da051eb904` (`pos 391`) | `Lighting of objects. Low-intensity obstacle lights on vehicles other than those associated with emergency or security shall be.?` | **`*A. flashing yellow.`** \| `B. fixed blue.` \| `C. flashing blue.` \| `D. fixed red.` |

---

## 4. Step-by-Step Non-Destructive Append Procedure (`898 -> 900` & `493 -> 500`)

> [!IMPORTANT]
> **Why Append ("Thêm nối tiếp") Is 100% Non-Destructive:**
> Using **Append** (`mode = "append"`) with **Keep All** (`duplicatePolicy = "keep_both"`) inserts only the `2` missing METEOROLOGY rows (`position 898–899`) and `7` missing AIR LAW rows (`position 493–499`).
> - **Zero existing `questions.id` or `question_options.id` UUIDs are deleted or altered.**
> - **100% of learner data is preserved:** `user_question_progress` (SM-2 intervals & confidence calibration), `starred_questions`, `user_question_notes`, `study_sessions`, `exam_attempts` / `exam_attempt_questions` historical snapshots, `coverage_cycles`, and the 3 Annex images already attached to AIR LAW `#323`, `#430`, and `#434`.
> - **DO NOT select "Thay thế toàn bộ" (`Replace Entire Set`)** on sets that already have study progress or attached images.

### Step 1 — Recover `METEOROLOGY` (`898 -> 900`)
1. Open the target `METEOROLOGY` study set (e.g., `/sets/c21cf863-b32b-42f5-b95b-46b7e2cf0755/import` or `/sets/9f0537fd-ad66-4d45-9a14-e14ffa6f9ea4/import`).
2. Upload **`docs/audit/import-lossless-recovery/METEOROLOGY_missing_2_StudyHub.txt`** (or paste its contents) and click **Phân tích / Xem trước** (`Analyze`).
3. Verify Preview shows **`2` câu hợp lệ (`0` lỗi)**.
4. Verify Save & Duplicate Options:
   - **Chế độ ghi dữ liệu (`Save Mode`):** **`Thêm nối tiếp` (`Append to Set`)** *(default)*.
   - **Xử lý câu trùng lặp (`Duplicate Handling`):** **`Giữ tất cả câu hỏi` (`Keep All`)** *(default after the lossless import fix; if running on an older build before deployment, expand Tùy chọn nâng cao and explicitly select `Giữ cả hai / Giữ tất cả` before clicking Import)*.
5. Click **`Nhập 2 câu hỏi`** (`Import 2 Questions`).
6. Confirm Step 3 reports: **`2` câu thêm thành công, `0` bỏ qua, `0` thất bại**, and total study set count equals **`900`**.

### Step 2 — Recover `AIRLAW` (`493 -> 500`)
1. Open `/sets/b20f26fa-0cd5-4e53-8ced-aaf28b5a5c47/import`.
2. Upload **`docs/audit/import-lossless-recovery/AIRLAW_missing_7_StudyHub.txt`** (or paste its contents) and click **Phân tích / Xem trước** (`Analyze`).
3. Verify Preview shows **`7` câu hợp lệ (`0` lỗi)**.
4. Verify Save & Duplicate Options:
   - **Chế độ ghi dữ liệu (`Save Mode`):** **`Thêm nối tiếp` (`Append to Set`)**.
   - **Xử lý câu trùng lặp (`Duplicate Handling`):** **`Giữ tất cả câu hỏi` (`Keep All`)** *(explicitly verify `Giữ tất cả` is active since all 7 questions match existing anchors `#52`, `#382`, `#385`, `#386`, `#387`, `#388`, `#393` in the set)*.
5. Click **`Nhập 7 câu hỏi`** (`Import 7 Questions`).
6. Confirm Step 3 reports: **`7` câu thêm thành công, `0` bỏ qua, `0` thất bại**, and total study set count equals **`500`** (while `#323`, `#430`, and `#434` keep their attached Annex images).
