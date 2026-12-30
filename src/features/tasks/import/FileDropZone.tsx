/**
 * The file box of an import: drop or choose a file, and the template to start
 * from. Shared by the consignment and the driver import.
 */
import { useRef, useState } from 'react';
import { DownloadIcon, FileSpreadsheetIcon, UploadIcon } from 'lucide-react';
import { Button } from '@/ui';
import { cn } from '@/lib/utils';
import { ACCEPTED_FILE_TYPES } from './readWorkbook';
import type { SheetCells } from './parseSheet';

export interface SheetInfo extends SheetCells {
  fileName: string;
  headerRow: number;
  /** Non-blank rows under the header. */
  dataRows: number;
}

interface Props {
  sheet: SheetInfo | null;
  parsing: boolean;
  fileError: string | null;
  onFile: (file: File) => void;
  onTemplate: () => void;
  templateError: string | null;
  /** What one row is, for the row count. */
  noun: [one: string, many: string];
  /** Under "Drop an Excel or CSV file here". */
  hint: string;
}

export function FileDropZone({ sheet, parsing, fileError, onFile, onTemplate, templateError, noun, hint }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  // A fragment: the messages are spaced by the step's own column.
  return (
    <>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onFile(f);
        }}
        className={cn(
          'flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors',
          dragging ? 'border-primary bg-primary/5' : fileError ? 'border-danger/50' : 'border-border',
        )}
      >
        <FileSpreadsheetIcon className="size-6 text-muted-foreground" aria-hidden />
        {parsing ? (
          <span className="text-sm text-muted-foreground">Reading the file…</span>
        ) : sheet ? (
          <span className="flex flex-col items-center gap-0.5">
            <span className="text-sm font-medium text-foreground">{sheet.fileName}</span>
            <span className="text-xs text-muted-foreground">
              {sheet.dataRows} {sheet.dataRows === 1 ? noun[0] : noun[1]} · column names on row {sheet.headerRow + 1}
            </span>
          </span>
        ) : (
          <span className="flex flex-col items-center gap-0.5">
            <span className="text-sm text-foreground">Drop an Excel or CSV file here</span>
            <span className="text-xs text-muted-foreground">{hint}</span>
          </span>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button
            variant="utility"
            size="sm"
            className="max-md:h-9"
            leadingIcon={<UploadIcon />}
            disabled={parsing}
            onClick={() => inputRef.current?.click()}
          >
            {sheet ? 'Choose another file' : 'Select file'}
          </Button>
          <button
            type="button"
            onClick={onTemplate}
            className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
          >
            <DownloadIcon className="size-3.5" aria-hidden />
            Download template
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_FILE_TYPES}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            // Cleared so choosing the same file again (after fixing it) still fires.
            e.target.value = '';
            if (f) onFile(f);
          }}
        />
      </div>
      {fileError && <p className="text-xs text-danger">{fileError}</p>}
      {templateError && <p className="text-xs text-danger">{templateError}</p>}
    </>
  );
}
