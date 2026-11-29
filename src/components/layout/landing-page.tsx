import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Headphones,
  Image as ImageIcon,
  Layers,
  Lock,
  PenLine,
  Printer,
  Repeat,
  Shuffle,
  Upload,
  Users,
  WifiOff,
} from "lucide-react";
import Image from "next/image";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import { BrandLogo } from "./brand-logo";
import { LandingLocaleShell } from "./landing-locale-shell";
import styles from "@/components/layout/landing-design.module.css";

interface LandingFeature {
  icon: React.ComponentType<{
    className?: string;
    "aria-hidden"?: boolean | "true" | "false";
  }>;
  title: string;
  desc: string;
}

function getStudyModes(vi: boolean): LandingFeature[] {
  return [
    {
      icon: Layers,
      title: vi ? "Thẻ ghi nhớ (Flashcards)" : "Flashcards",
      desc: vi
        ? "Lật thẻ mượt, phím tắt nhanh, lọc thẻ chưa thuộc và hỗ trợ công thức toán học."
        : "Crisp card flips, keyboard controls, unknown-card loops, and math notation.",
    },
    {
      icon: Repeat,
      title: vi ? "Học thích ứng (SM-2)" : "Adaptive Learn (SM-2)",
      desc: vi
        ? "Lặp lại ngắt quãng kết hợp mức độ tự tin giúp câu sai quay lại đúng thời điểm."
        : "Spaced repetition calibrated by confidence so weak items return on time.",
    },
    {
      icon: CheckCircle2,
      title: vi ? "Luyện trắc nghiệm" : "Practice Drill",
      desc: vi
        ? "Hiện đáp án và giải thích tức thì; lọc theo chương, thẻ, câu sai hoặc câu gắn sao."
        : "Instant answer feedback with explanations; filter by chapter, mistakes, or stars.",
    },
    {
      icon: Clock,
      title: vi ? "Thi thử nhiều môn" : "Multi-Subject Mock Exams",
      desc: vi
        ? "Ghép nhiều học phần, phủ 100% câu hỏi, bấm giờ, tự lưu và phân tích điểm theo chương."
        : "Combine sets, run full-coverage cycles, timed autosave, and topic breakdowns.",
    },
    {
      icon: PenLine,
      title: vi ? "Gõ đáp án (Write)" : "Typed Recall (Write)",
      desc: vi
        ? "Tự nhập câu trả lời chủ động, tùy chọn so khớp hoa thường và dấu tiếng Việt."
        : "Active recall grading with configurable case and diacritic tolerance.",
    },
    {
      icon: Headphones,
      title: vi ? "Nghe & Gõ (Spell)" : "Listen & Type (Spell)",
      desc: vi
        ? "Luyện nghe phát âm hoặc tệp âm thanh đính kèm và gõ lại chính xác từng ký tự."
        : "Practice listening from attached audio clips or speech playback and type answers.",
    },
    {
      icon: Shuffle,
      title: vi ? "Ghép cặp (Match)" : "Timed Match",
      desc: vi
        ? "Ghép cặp câu hỏi — đáp án bấm giờ rõ ràng, mượt trên cả cảm ứng lẫn bàn phím."
        : "Disambiguated timed pair matching built for touch and keyboard navigation.",
    },
    {
      icon: ImageIcon,
      title: vi ? "Sơ đồ tương tác" : "Interactive Diagrams",
      desc: vi
        ? "Gắn nhãn hình ảnh giải phẫu, bản đồ, mạch điện và ôn điểm nóng trực quan."
        : "Pin interactive labels on anatomy, maps, and diagrams for visual recall.",
    },
  ];
}

function getImportFormats(vi: boolean): LandingFeature[] {
  return [
    {
      icon: FileText,
      title: "Word (.docx) & PDF",
      desc: vi
        ? "Nhận diện đáp án in đậm, tô sáng, màu chữ, bảng Word, hình ảnh nhúng và lớp chữ PDF."
        : "Detects bold, highlight, color, Word tables, embedded images, and text-layer PDFs.",
    },
    {
      icon: FileSpreadsheet,
      title: "Excel & CSV (.xlsx)",
      desc: vi
        ? "Ánh xạ cột trực quan, giữ trọn 12 dạng câu hỏi, hỗ trợ UTF-8 tiếng Việt đầy đủ."
        : "Visual column mapping across 12 question types with full UTF-8 preservation.",
    },
    {
      icon: Upload,
      title: "EduQuiz · Quizlet · TXT",
      desc: vi
        ? "Hỗ trợ dấu sao *B., dòng Đáp án:, bảng đáp án cuối trang, TSV và sao lưu JSON."
        : "Supports *B. markers, inline answers, end keys, Quizlet TSV, and JSON backups.",
    },
    {
      icon: Printer,
      title: vi ? "Xuất PDF in ấn" : "Printable PDF Export",
      desc: vi
        ? "Tạo đề thi giấy, phiếu đáp án, lời giải hoặc tờ thẻ ghi nhớ chuẩn phông tiếng Việt."
        : "Generate printable exam papers, answer keys, and flashcards with full diacritics.",
    },
  ];
}

function LandingNav({ locale }: { locale: Locale }) {
  const vi = locale === "vi";
  return (
    <nav
      aria-label={vi ? "Điều hướng trang chủ" : "Landing"}
      className="hidden items-center gap-6 md:flex"
    >
      <a
        href="#modes"
        className="text-muted-foreground hover:text-foreground text-sm font-medium transition-colors"
      >
        {vi ? "8 Chế độ học" : "8 Study Modes"}
      </a>
      <a
        href="#import"
        className="text-muted-foreground hover:text-foreground text-sm font-medium transition-colors"
      >
        {vi ? "Nhập & Xuất đề" : "Import & Export"}
      </a>
      <a
        href="#highlights"
        className="text-muted-foreground hover:text-foreground text-sm font-medium transition-colors"
      >
        {vi ? "Ngoại tuyến & Riêng tư" : "Offline & Privacy"}
      </a>
    </nav>
  );
}

function LandingHeaderActions({ locale }: { locale: Locale }) {
  const vi = locale === "vi";
  return (
    <>
      <Link
        href="/login"
        prefetch={false}
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "hidden min-h-11 px-2.5 sm:inline-flex sm:min-h-9 sm:px-3",
        )}
      >
        {vi ? "Đăng nhập" : "Sign in"}
      </Link>
      <Link
        href="/register"
        prefetch={false}
        className={cn(
          buttonVariants({ size: "sm" }),
          "min-h-11 px-3 sm:min-h-9 sm:px-4",
        )}
      >
        {vi ? "Đăng ký" : "Sign up"}
      </Link>
    </>
  );
}

function LandingBody({ locale }: { locale: Locale }) {
  const vi = locale === "vi";
  const studyModes = getStudyModes(vi);
  const importFormats = getImportFormats(vi);

  const highlights = [
    { icon: WifiOff, title: vi ? "Học ngoại tuyến" : "Study offline", text: vi ? "Tải học phần để ôn khi mất mạng. Tiến độ đồng bộ khi bạn kết nối lại." : "Download a set to study offline. Your progress syncs when you reconnect." },
    { icon: Users, title: vi ? "Học cùng bạn bè" : "Study together", text: vi ? "Mời bạn xem hoặc chỉnh sửa học phần. Bạn có thể thu hồi liên kết bất cứ lúc nào." : "Invite classmates to view or edit a set. Revoke a share link at any time." },
    { icon: Lock, title: vi ? "Tài liệu của riêng bạn" : "Private by default", text: vi ? "Học phần mới luôn riêng tư. Bạn có thể sao lưu nội dung sang JSON, Excel hoặc PDF." : "New sets start private. Export your material to JSON, Excel or PDF." },
  ];

  return (
    <>
      <main id="main-content" className={cn(styles.page, "flex-1")}>
        <section className={styles.hero}>
          <picture className={styles.heroArt}>
            <source media="(max-width: 700px)" srcSet="/brand/atlas-detail.webp" />
            <Image src="/brand/atlas-relief.webp" alt="" fill sizes="(min-width: 1440px) 990px, 78vw" fetchPriority="high" loading="eager" />
          </picture>
          <div className={styles.heroCopy}>
            <p className={styles.kicker}>{vi ? "Không gian tự học của bạn" : "Your personal study space"}</p>
            <h1 className={styles.heroTitle}>
              {vi ? "Học theo nhịp " : "Make learning "}
              <span>{vi ? "của riêng bạn." : "your own."}</span>
            </h1>
            <p className={styles.heroDescription}>
              {vi ? "Biến bộ câu hỏi và tài liệu trên lớp thành thẻ ghi nhớ, bài luyện tập và đề thi thử của riêng bạn." : "Turn class notes and question banks into flashcards, practice sessions, and mock exams."}
            </p>
            <div className={styles.heroActions}>
              <Link href="/register" prefetch={false} className={styles.start}>
                {vi ? "Bắt đầu học miễn phí" : "Start studying free"} <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
              <Link href="/login" prefetch={false} className={styles.signIn}>{vi ? "Đăng nhập" : "Sign in"}</Link>
            </div>
          </div>
        </section>
        <nav className={styles.index} aria-label={vi ? "Bắt đầu với StudyHub" : "Get started with StudyHub"}>
          <Link href="/import" prefetch={false}><Upload aria-hidden="true" />{vi ? "Nhập tài liệu" : "Import material"}<ArrowUpRight aria-hidden="true" /></Link>
          <a href="#modes"><Layers aria-hidden="true" />{vi ? "Khám phá chế độ học" : "Explore study modes"}<ArrowUpRight aria-hidden="true" /></a>
          <Link href="/exams/new" prefetch={false}><CheckCircle2 aria-hidden="true" />{vi ? "Tạo đề thi thử" : "Build a mock exam"}<ArrowUpRight aria-hidden="true" /></Link>
        </nav>

        <section id="modes" className="border-y bg-card">
          <div className={cn(styles.section, styles.modeSection)}>
            <div>
              <h2 className={styles.sectionHeading}>{vi ? "Có nhiều cách để ghi nhớ." : "More than one way to remember."}</h2>
            </div>
            <div className={styles.modeGrid}>
              {studyModes.map(({ icon: Icon, title, desc }) => (
                <details key={title} className={cn(styles.mode, "group")}>
                  <summary>
                    <Icon aria-hidden="true" className="text-primary size-6 shrink-0" />
                    <span className={styles.modeLabel}>{title}<ChevronDown aria-hidden="true" className="text-muted-foreground size-4 shrink-0 transition-transform group-open:rotate-180" /></span>
                  </summary>
                  <p>{desc}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="import" className={cn(styles.section, "grid gap-8 lg:grid-cols-[.85fr_1.3fr] lg:gap-16")}>
          <div>
            <h2 className={styles.sectionHeading}>{vi ? "Từ trang tài liệu đến buổi ôn tập." : "From class notes to your next study session."}</h2>
            <Link prefetch={false} href="/import" className="text-primary mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold hover:underline">{vi ? "Nhập tài liệu" : "Import material"} <ArrowRight aria-hidden="true" className="size-4" /></Link>
          </div>
          <div className={styles.formatGrid}>
            {importFormats.map(({ icon: Icon, title, desc }) => (
              <div key={title}>
                <Icon aria-hidden="true" className="text-primary mb-4 size-6 shrink-0" />
                <h3 className="text-base font-semibold">{title}</h3>
                <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="highlights" className={styles.trust}>
          <div className="mx-auto grid max-w-6xl gap-7 px-5 py-10 sm:grid-cols-3 sm:px-8 sm:py-12">
            {highlights.map(({ icon: Icon, title, text }) => (
              <div key={title}>
                <Icon aria-hidden="true" className="text-primary mb-3 size-5" />
                <h2 className="text-lg font-semibold tracking-tight">{title}</h2><p className="text-muted-foreground mt-2 max-w-sm text-sm leading-relaxed">{text}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <footer className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-8">
        <BrandLogo priority="lazy" />
        <div className="flex flex-wrap gap-5 text-sm">
          <Link className="inline-flex min-h-11 items-center hover:underline" prefetch={false} href="/dashboard">{vi ? "Trang chủ" : "Home"}</Link>
          <Link className="inline-flex min-h-11 items-center hover:underline" prefetch={false} href="/login">{vi ? "Đăng nhập" : "Sign in"}</Link>
          <Link className="inline-flex min-h-11 items-center hover:underline" prefetch={false} href="/register">{vi ? "Đăng ký" : "Sign up"}</Link>
        </div>
      </footer>
    </>
  );
}

export function LandingPage() {
  return (
    <LandingLocaleShell
      brandLogo={<><span className="max-[359px]:hidden"><BrandLogo /></span><span className="min-[360px]:hidden"><BrandLogo variant="icon" /></span></>}
      viNav={<LandingNav locale="vi" />}
      enNav={<LandingNav locale="en" />}
      viHeaderActions={<LandingHeaderActions locale="vi" />}
      enHeaderActions={<LandingHeaderActions locale="en" />}
      viContent={<LandingBody locale="vi" />}
      enContent={<LandingBody locale="en" />}
    />
  );
}
