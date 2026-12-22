import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog';
import type { ButtonVariant } from './button.tsx';
import { buttonClass } from './button.tsx';

const FADE = 'transition-opacity duration-150 entering:opacity-0 leaving:opacity-0 motion-reduce:transition-none';
export const backdropClass = `fixed inset-0 z-40 bg-black/50 ${FADE}`;
export const panelClass = `fixed inset-0 z-50 m-auto h-fit max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-xl bg-surface p-7 text-ink shadow-2xl outline-none ${FADE}`;
export const dialogTitleClass = 'font-condensed text-xl font-semibold';

/** 刪除前的確認。action 失敗時留在原地顯示原因，可以直接再試 */
export function ConfirmDelete({ label, name, variant, title, description, action }: {
  label: string;
  /** 觸發按鈕的完整名稱，例如「刪除 每日對帳」 */
  name: string;
  variant: ButtonVariant;
  title: string;
  description: string;
  action: () => Promise<unknown>;
}) {
  return (
    <AlertDialog pendingAnnouncement="刪除中">
      <AlertDialogTrigger aria-label={name} className={buttonClass(variant)}>{label}</AlertDialogTrigger>
      <AlertDialogBackdrop className={backdropClass} />
      <AlertDialogContent className={`${panelClass} w-[min(26rem,calc(100vw-2rem))]`}>
        <AlertDialogTitle className={dialogTitleClass}>{title}</AlertDialogTitle>
        <AlertDialogDescription className="mt-2 text-muted">{description}</AlertDialogDescription>
        <AlertDialogClose
          value="confirm"
          action={action}
          data-agent-confirm={`${title}${description}`}
          render={(props, state) => (
            <div className="mt-6">
              <p role="alert" className="mb-3 text-critical empty:hidden">{state.error instanceof Error ? state.error.message : null}</p>
              <div className="flex justify-end gap-2">
                <AlertDialogClose className={buttonClass()}>取消</AlertDialogClose>
                <button {...props} className={buttonClass('danger')}>{state.pending ? '刪除中…' : '永久移除'}</button>
              </div>
            </div>
          )}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}
