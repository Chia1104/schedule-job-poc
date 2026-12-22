import { Tooltip, TooltipContent, TooltipTrigger, createTooltipController } from '@ui-sdk/react/tooltip';
import type { ReactNode } from 'react';
import { createContext, use, useState } from 'react';

const HintContext = createContext<ReturnType<typeof createTooltipController<string>> | null>(null);

/** 一整張表或圖共用一個 tooltip；裡面的 Hint 按下去也會開，觸控螢幕才看得到 */
export function HintArea({ children, 'aria-label': ariaLabel }: { children: ReactNode; 'aria-label': string }) {
  const [controller] = useState(() => createTooltipController<string>());
  return (
    <HintContext value={controller}>
      {children}
      <Tooltip controller={controller} toggleable>
        <TooltipContent<string>
          aria-label={ariaLabel}
          sideOffset={6}
          className="max-w-64 rounded-md bg-ink px-2.5 py-1.5 text-xs text-surface shadow-lg transition-opacity duration-100 entering:opacity-0 leaving:opacity-0 motion-reduce:transition-none"
        >
          {(state) => state.payload}
        </TooltipContent>
      </Tooltip>
    </HintContext>
  );
}

export function Hint({ text, children, ...props }: {
  text: string;
  children?: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
}) {
  const controller = use(HintContext);
  if (!controller) throw new Error('Hint 必須放在 HintArea 裡');
  return <TooltipTrigger controller={controller} payload={text} {...props}>{children}</TooltipTrigger>;
}
