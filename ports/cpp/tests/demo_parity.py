"""C++ screen bodies versus the shared, unmodified TypeScript expectations."""
import json
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[2]
cases = json.loads((root / 'conformance/fixtures/demo-parity.json').read_text())
# Both border modes: 10 screens x 3 themes x 4 sizes x collapsed/not.
assert len(cases) == 240, f'expected 240 cases, got {len(cases)}'
# The memory screen is drawn from what it has seen: 5 moments along one recorded
# trace x 3 themes x 4 sizes x collapsed/not.
memory = root / 'conformance/fixtures/demo-memory.json'
memory_cases = json.loads(memory.read_text())['cases']
assert len(memory_cases) == 120, f'expected 120 memory cases, got {len(memory_cases)}'
cases += [{**case, 'screen': 'memory', 'moment': index} for index, case in enumerate(memory_cases)]
for case in cases:
    command = [sys.argv[1], str(case['width']), str(case['height']),
               case['theme'], '--hashes', case['screen']]
    if case.get('collapsed'):
        command.append('--collapsed')
    if 'moment' in case:
        command += ['--moment', str(memory), str(case['moment'])]
    result = subprocess.run(command, capture_output=True, text=True, check=True, timeout=20)
    hashes = json.loads(result.stdout)
    assert hashes == case['hashes'], (case['screen'], case.get('moment'), case['theme'], case['width'],
                                     'collapsed' if case.get('collapsed') else 'open',
                                     [i for i, (a, b) in enumerate(zip(hashes, case['hashes'])) if a != b])
print(f'C++: all {len(cases)} TypeScript reference frames match exactly (glyphs/colors/attributes).')
