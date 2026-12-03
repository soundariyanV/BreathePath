import sys
from pathlib import Path

# Allow running pytest from the repository root or from backend/.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
