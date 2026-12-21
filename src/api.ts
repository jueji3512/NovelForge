import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppStateStore,
  BatchResult,
  BuildResult,
  CleanupContextPreview,
  CleanupInlineStrip,
  CleanupOptions,
  CleanupPreview,
  CompendiumPreviewPage,
  ConvertFilePage,
  ConvertOptions,
  ConvertPreview,
  DiffPreview,
  DiffPreviewPage,
  FileTextWindow,
  FormatOptions,
  MergeOptions,
  PresetStore,
  PreviewChapterInput,
  RenamePlanItem,
  ReplacePreview,
  ReplaceQuery,
  ScanMode,
  ScanResult,
  SplitChapterContentPage,
  SplitPreview,
  SplitResult,
} from "./types";

export const api = {
  pickFolder: () => open({ directory: true, multiple: false, title: "选择书稿文件夹" }) as Promise<string | null>,
  pickFiles: () =>
    open({
      directory: false,
      multiple: true,
      title: "选择章节文本文件（可多选）",
      filters: [
        { name: "文本文件", extensions: ["txt", "md"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    }) as Promise<string[] | null>,
  pickSingleFile: () =>
    open({
      directory: false,
      multiple: false,
      title: "选择要拆分的合订本/大文本文件",
      filters: [{ name: "文本文件", extensions: ["txt"] }],
    }) as Promise<string | null>,
  pickSavePath: (defaultPath?: string) =>
    save({
      title: "选择合订本输出位置",
      defaultPath,
      filters: [{ name: "文本文件", extensions: ["txt"] }],
    }) as Promise<string | null>,

  scanDirectory: (dir: string, mode: ScanMode, options: FormatOptions, excludeOutput?: string) =>
    invoke<ScanResult>("cmd_scan_directory", {
      dir,
      mode,
      options,
      excludeOutput: excludeOutput || null,
    }),

  scanFiles: (paths: string[], mode: ScanMode, options: FormatOptions) =>
    invoke<ScanResult>("cmd_scan_files", { paths, mode, options }),

  defaultOutputPath: (dir: string) => invoke<string>("cmd_default_output_path", { dir }),

  previewDiff: (path: string, mode: ScanMode, options: FormatOptions) =>
    invoke<DiffPreview>("cmd_preview_diff", { path, mode, options }),

  previewDiffPage: (path: string, mode: ScanMode, options: FormatOptions, page: number, pageSize: number) =>
    invoke<DiffPreviewPage>("cmd_preview_diff_page", { path, mode, options, page, pageSize }),

  readFileText: (path: string) => invoke<[string, string]>("cmd_read_file_text", { path }),

  readFileWindow: (path: string, centerLine?: number | null, radius?: number) =>
    invoke<FileTextWindow>("cmd_read_file_window", {
      path,
      centerLine: centerLine ?? null,
      radius: radius ?? null,
    }),

  saveFileText: (path: string, content: string, encodingName: string) =>
    invoke<void>("cmd_save_file_text", { path, content, encodingName }),

  saveFileWindow: (
    path: string,
    startLine: number,
    endLine: number,
    content: string,
    encodingName: string
  ) =>
    invoke<void>("cmd_save_file_window", {
      path,
      startLine,
      endLine,
      content,
      encodingName,
    }),

  openFileWith: (path: string, chooseApp: boolean) =>
    invoke<void>("cmd_open_file_with", { path, chooseApp }),

  applyInPlace: (paths: string[], mode: ScanMode, options: FormatOptions) =>
    invoke<BatchResult>("cmd_apply_in_place", { paths, mode, options }),

  buildCompendium: (
    orderedPaths: string[],
    mode: ScanMode,
    formatOptions: FormatOptions,
    mergeOptions: MergeOptions,
    outputPath: string
  ) =>
    invoke<BuildResult>("cmd_build_compendium", {
      orderedPaths,
      mode,
      formatOptions,
      mergeOptions,
      outputPath,
    }),

  previewCompendiumPage: (
    chapters: PreviewChapterInput[],
    mergeOptions: MergeOptions,
    page: number,
    pageSize: number
  ) =>
    invoke<CompendiumPreviewPage>("cmd_preview_compendium_page", {
      chapters,
      mergeOptions,
      page,
      pageSize,
    }),

  previewRename: (paths: string[], mode: ScanMode, options: FormatOptions, syncFilename: boolean) =>
    invoke<RenamePlanItem[]>("cmd_preview_rename", { paths, mode, options, syncFilename }),

  applyRename: (paths: string[], mode: ScanMode, options: FormatOptions, syncFilename: boolean) =>
    invoke<BatchResult>("cmd_apply_rename", { paths, mode, options, syncFilename }),

  previewSplit: (sourcePath: string, customRegex?: string) =>
    invoke<SplitPreview>("cmd_preview_split", { sourcePath, customRegex: customRegex || null }),

  previewSplitChapter: (
    sourcePath: string,
    startLine: number,
    endLine: number,
    page: number,
    pageSize: number
  ) =>
    invoke<SplitChapterContentPage>("cmd_preview_split_chapter", {
      sourcePath,
      startLine,
      endLine,
      page,
      pageSize,
    }),

  executeSplit: (
    sourcePath: string,
    outputDir: string,
    customRegex: string | undefined,
    options: FormatOptions
  ) =>
    invoke<SplitResult>("cmd_execute_split", {
      sourcePath,
      outputDir,
      customRegex: customRegex || null,
      options,
    }),

  previewReplace: (paths: string[], query: ReplaceQuery) =>
    invoke<ReplacePreview>("cmd_preview_replace", { paths, query }),

  executeReplace: (paths: string[], query: ReplaceQuery) =>
    invoke<BatchResult>("cmd_execute_replace", { paths, query }),

  previewConvert: (paths: string[], options: ConvertOptions) =>
    invoke<ConvertPreview>("cmd_preview_convert", { paths, options }),

  previewConvertFilePage: (path: string, options: ConvertOptions, page: number, pageSize: number) =>
    invoke<ConvertFilePage>("cmd_preview_convert_file_page", {
      path,
      options,
      page,
      pageSize,
    }),

  executeConvert: (paths: string[], options: ConvertOptions, outputDir?: string | null) =>
    invoke<BatchResult>("cmd_execute_convert", {
      paths,
      options,
      outputDir: outputDir || null,
    }),

  previewCleanupSingleFile: (sourcePath: string, options: CleanupOptions) =>
    invoke<CleanupPreview>("cmd_preview_cleanup_single_file", { sourcePath, options }),

  previewCleanupContext: (sourcePath: string, lineNo: number, radius = 6) =>
    invoke<CleanupContextPreview>("cmd_preview_cleanup_context", { sourcePath, lineNo, radius }),

  clearCleanupCache: () => invoke<void>("cmd_clear_cleanup_cache"),

  executeCleanupSingleFile: (
    sourcePath: string,
    outputPath: string,
    lineNos: number[],
    inlineStrips: CleanupInlineStrip[],
    maxConsecutiveBlankLines: number | null
  ) =>
    invoke<BatchResult>("cmd_execute_cleanup_single_file", {
      sourcePath,
      outputPath,
      lineNos,
      inlineStrips,
      maxConsecutiveBlankLines,
    }),

  loadPresets: () => invoke<PresetStore>("cmd_load_presets"),

  savePresets: (store: PresetStore) => invoke<PresetStore>("cmd_save_presets", { store }),

  resetPresets: () => invoke<PresetStore>("cmd_reset_presets"),

  loadAppState: () => invoke<AppStateStore>("cmd_load_app_state"),

  saveAppState: (store: AppStateStore) => invoke<AppStateStore>("cmd_save_app_state", { store }),
};
