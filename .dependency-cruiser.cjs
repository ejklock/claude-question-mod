module.exports = {
  "forbidden": [
    {
      "name": "no-cycles",
      "severity": "error",
      "from": {},
      "to": {
        "circular": true
      }
    }
  ],
  "options": {
    // core/vendor holds the generated TypeBox bundle; its own import cycles are not this project's to fix.
    "exclude": {
      "path": "^core/vendor/"
    },
    "doNotFollow": {
      "path": "node_modules"
    },
    "tsPreCompilationDeps": true,
    "tsConfig": {
      "fileName": "tsconfig.json"
    }
  }
};
