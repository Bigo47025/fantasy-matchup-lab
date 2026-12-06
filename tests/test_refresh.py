import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import refresh_data as rd  # noqa: E402


class RefreshHelpers(unittest.TestCase):
    def test_implied_scores_add_up(self):
        home, away = rd.implied_scores(44.5, -3)       # home favoured by 3
        self.assertEqual(home, 23.8)
        self.assertEqual(round(home + away, 1), 44.5)
        self.assertGreater(home, away)

    def test_underdog_home(self):
        home, away = rd.implied_scores(38.5, 6.0)      # home is a 6-point underdog
        self.assertEqual((home, away), (16.3, 22.2))

    def test_rounding_is_half_up(self):
        self.assertEqual(rd.r1(23.25), 23.3)
        self.assertEqual(rd.r1(23.75), 23.8)

    def test_team_codes(self):
        self.assertEqual(rd.tm("WSH"), "WAS")
        self.assertEqual(rd.tm("KC"), "KC")


if __name__ == "__main__":
    unittest.main()
