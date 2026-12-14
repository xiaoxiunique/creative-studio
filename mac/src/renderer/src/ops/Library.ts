import { createContext } from 'react';
import type { AccountSummary } from '@shared/types';
import type { AmuxConfig } from '../creation/client';
import type { CreationProject } from '../creation/types';

/** 同一窗口已加载的项目和账号，用于选择模板、显示头像和跨模式跳转。 */
export const OpsLibrary = createContext<{
  projects: CreationProject[];
  summaries: AccountSummary[];
  config: AmuxConfig | null;
  openProject: (name: string) => void;
}>({ projects: [], summaries: [], config: null, openProject: () => {} });
