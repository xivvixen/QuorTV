import 'package:flutter_test/flutter_test.dart';
import 'package:quortv/utils/title_matcher.dart';

void main() {
  group('TitleMatcher', () {
    test('normalizes Chinese/Arabic season numbers and Part suffixes', () {
      expect(
        TitleMatcher.normalizeTitle('夜樱家的大作战 第二季 Part 2'),
        equals(TitleMatcher.normalizeTitle('夜樱家的大作战第2季 Part 2')),
      );
      expect(
        TitleMatcher.normalizeTitle('夜樱家的大作战 Season 2 Part.2'),
        equals(TitleMatcher.normalizeTitle('夜樱家的大作战第二季part2')),
      );
    });

    test('buildFallbackQueries builds ordered simplified fallbacks', () {
      final qs = TitleMatcher.buildFallbackQueries('夜樱家的大作战 第二季 Part 2');
      expect(qs.first, '夜樱家的大作战 第二季 Part 2');
      expect(qs[1], '夜樱家的大作战');
      expect(qs, contains('夜樱家的大作战第2季'));
    });

    test('matchTier accepts exact, part-merged Season 2, and rejects unrelated or wrong season', () {
      expect(
        TitleMatcher.matchTier(
          candidateTitle: '夜樱家的大作战第2季 Part 2',
          targetTitle: '夜樱家的大作战 第二季 Part 2',
          candidateYear: '2026',
          targetYear: '2026',
        ),
        0,
      );
      expect(
        TitleMatcher.matchTier(
          candidateTitle: '夜樱家的大作战第2季',
          targetTitle: '夜樱家的大作战 第二季 Part 2',
          candidateYear: '2026',
          targetYear: '2026',
        ),
        1,
      );
      expect(
        TitleMatcher.matchTier(
          candidateTitle: '夜樱家的大作战 第一季',
          targetTitle: '夜樱家的大作战 第二季 Part 2',
          candidateYear: '2024',
          targetYear: '2026',
        ),
        -1,
      );
      expect(
        TitleMatcher.matchTier(
          candidateTitle: '夜樱四重奏',
          targetTitle: '夜樱家的大作战 第二季 Part 2',
          candidateYear: '2008',
          targetYear: '2026',
        ),
        -1,
      );
    });
  });
}
