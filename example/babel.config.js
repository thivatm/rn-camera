const path = require('path');
const { getConfig } = require('react-native-builder-bob/babel-config');
const pkg = require('../package.json');

const root = path.resolve(__dirname, '..');

module.exports = getConfig(
    {
        presets: ['module:@react-native/babel-preset'],
        plugins: [
            [
                // `import { … } from '@env'` reads example/.env (gitignored).
                // Restart Metro with --reset-cache after changing it.
                'module:react-native-dotenv',
                {
                    moduleName: '@env',
                    path: path.resolve(__dirname, '.env'),
                    safe: false,
                    allowUndefined: true,
                },
            ],
        ],
    },
    { root, pkg }
);
