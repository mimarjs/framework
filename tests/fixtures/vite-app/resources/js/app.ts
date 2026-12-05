import { greet } from 'app/resources/js/lib/greet.ts'

document.body.dataset.greeting = greet('app')
void import('./pages/home.ts').then(({ home }) => {
    document.body.insertAdjacentHTML('beforeend', home())
})
