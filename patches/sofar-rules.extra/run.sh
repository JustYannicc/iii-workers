# Breaks one rule at a time: a test has to notice each.
python3 -I "$(cd "$(dirname "$0")" && pwd)/mutants.py"
