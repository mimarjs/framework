import { Plan } from './components/Plan'

export default function Portal({ plan }: { plan: string }) {
    return <Plan name={plan} />
}
