verify:
    npm run lint
    npx --no-install tsc --noEmit
    npm run test
