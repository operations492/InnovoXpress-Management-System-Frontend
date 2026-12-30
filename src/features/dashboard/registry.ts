import type { ComponentType } from 'react';
import type { IconName } from '@/ui';
import { AlertsCard } from './cards/AlertsCard';
import { CustomerCard } from './cards/CustomerCard';
import { DriverMapCard } from './cards/DriverMapCard';
import { FailedCard } from './cards/FailedCard';
import { HistoryCard } from './cards/HistoryCard';
import { LastDeliveriesCard } from './cards/LastDeliveriesCard';
import { ProgressCard } from './cards/ProgressCard';
import { StatusCard } from './cards/StatusCard';
import { TaskOverviewCard } from './cards/TaskOverviewCard';
import { TeamCard } from './cards/TeamCard';
import { UnassignedDueCard } from './cards/UnassignedDueCard';

export interface CardDef {
  /** Saved in people's layouts: never rename one. */
  id: string;
  title: string;
  icon: IconName;
  /** Size when it is added, and the smallest it can be made, in grid cells. */
  w: number;
  h: number;
  minW: number;
  minH: number;
  Component: ComponentType;
}

/** Every card there is. A new card is one line here and its component. */
export const CARDS: readonly CardDef[] = [
  { id: 'overview', title: 'Task Overview', icon: 'grid', w: 4, h: 3, minW: 3, minH: 2, Component: TaskOverviewCard },
  { id: 'alerts', title: 'Alerts', icon: 'bell', w: 4, h: 3, minW: 3, minH: 2, Component: AlertsCard },
  { id: 'by-status', title: 'Active Tasks by Status', icon: 'chart', w: 4, h: 3, minW: 3, minH: 2, Component: StatusCard },
  { id: 'progress', title: "Today's Progress", icon: 'check', w: 8, h: 4, minW: 5, minH: 2, Component: ProgressCard },
  { id: 'last-deliveries', title: 'Last Deliveries', icon: 'package', w: 4, h: 4, minW: 3, minH: 2, Component: LastDeliveriesCard },
  { id: 'unassigned-due', title: 'Due Today, Unassigned', icon: 'clock', w: 12, h: 4, minW: 6, minH: 3, Component: UnassignedDueCard },
  { id: 'driver-map', title: 'Last Known Locations', icon: 'map', w: 8, h: 5, minW: 3, minH: 3, Component: DriverMapCard },
  { id: 'team', title: 'Active Team Members', icon: 'users', w: 4, h: 5, minW: 3, minH: 2, Component: TeamCard },
  { id: 'history', title: 'Task History', icon: 'chart', w: 4, h: 3, minW: 3, minH: 2, Component: HistoryCard },
  { id: 'failed', title: 'Recent Failed Tasks', icon: 'flag', w: 4, h: 3, minW: 3, minH: 2, Component: FailedCard },
  { id: 'by-customer', title: 'Active Tasks by Customer', icon: 'building', w: 4, h: 3, minW: 3, minH: 2, Component: CustomerCard },
];
