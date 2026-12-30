import { useMemo } from 'react';
import { Avatar } from '@/ui';
import type { DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import { useDriversStore } from '@/store/DriversProvider';
import { CardFrame } from '../CardFrame';
import { CardRow } from '../parts';
import { useCard, useSample } from '../useDashboard';

const TITLE = 'Active Team Members';

interface MemberProps {
  id: string;
  name: string;
  photoUrl?: string | null;
  onShift: boolean;
  open: number;
}

export function TeamCard() {
  const sample = useSample();
  return sample ? <SampleTeam sample={sample} /> : <LiveTeam />;
}

/** Counts and shifts from the dashboard's answer, because nothing refreshes the roster by itself; it gives names and faces. */
function LiveTeam() {
  const { drivers, loading, error } = useDriversStore();
  const { data, failed } = useCard((d) => d.drivers);

  const team = useMemo(() => {
    const listed = new Map(data?.map((d) => [d.id, d]));
    return drivers
      .flatMap((d) => {
        const now = listed.get(d.id);
        return now ? [{ ...d, open: now.open, onShift: now.onShift }] : [];
      })
      .sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
  }, [drivers, data]);

  return (
    <CardFrame
      title={TITLE}
      more="/drivers"
      loading={!data || loading}
      failed={failed || (error !== null && drivers.length === 0)}
      empty={team.length === 0}
    >
      {team.map((d) => (
        <Member key={d.id} id={d.id} name={d.name} photoUrl={d.photoUrl} onShift={d.onShift} open={d.open} />
      ))}
    </CardFrame>
  );
}

function SampleTeam({ sample }: { sample: DashboardDto }) {
  return (
    <CardFrame title={TITLE} more="/drivers">
      {sample.lastDeliveries.map((d) => (
        <Member
          key={d.driverId}
          id={d.driverId}
          name={d.driver}
          onShift
          open={sample.drivers.find((x) => x.id === d.driverId)?.open ?? 0}
        />
      ))}
    </CardFrame>
  );
}

function Member({ id, name, photoUrl, onShift, open }: MemberProps) {
  return (
    <CardRow
      to={boardLink({ board: 'active', driverId: id, who: name })}
      lead={<Avatar name={name} src={photoUrl} size={35} />}
      value={open}
      title={name}
      className="min-h-[51px]"
    >
      {name}
      {!onShift && <span className="block text-xs text-muted-foreground">Off shift</span>}
    </CardRow>
  );
}
