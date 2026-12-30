import type { DashboardWidget } from '@/lib/api';
import { Button, Modal, Switch } from '@/ui';
import { CardBody } from './CardGrid';
import { CARDS } from './registry';
import type { CardDef } from './registry';
import { SAMPLE_DASHBOARD } from './sample';
import { SampleContext } from './useDashboard';

interface AddCardsModalProps {
  open: boolean;
  onClose: () => void;
  /** The draft: this window changes nothing else, and saves nothing. */
  widgets: DashboardWidget[];
  onAdd: (card: CardDef) => void;
  onRemove: (id: string) => void;
  onReset: () => void;
}

/** Every card there is, drawn with made-up orders, each with a switch. */
export function AddCardsModal({ open, onClose, widgets, onAdd, onRemove, onReset }: AddCardsModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Reports to Dashboard"
      width={980}
      footer={
        <div className="flex justify-between gap-2">
          <Button size="sm" onClick={onReset}>
            Reset Dashboard
          </Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <SampleContext.Provider value={SAMPLE_DASHBOARD}>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CARDS.map((card) => (
            <li key={card.id} className="min-w-0 space-y-2">
              <div inert aria-hidden="true" className="h-44 overflow-hidden">
                <CardBody id={card.id} />
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-2 px-1 text-sm text-foreground">
                {card.title}
                <Switch
                  checked={widgets.some((p) => p.id === card.id)}
                  onChange={(e) => (e.target.checked ? onAdd(card) : onRemove(card.id))}
                />
              </label>
            </li>
          ))}
        </ul>
      </SampleContext.Provider>
    </Modal>
  );
}
