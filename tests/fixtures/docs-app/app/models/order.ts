import { column, Model } from 'mimarjs/model'

/** The order the broadcasting guide sends updates about. */
export class Order extends Model('orders', {
    id: column.id(),
    userId: column.foreignId(),
    status: column.string(),
    trackingUrl: column.string().nullable(),
    ...column.timestamps(),
}) {}
