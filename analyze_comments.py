#!/usr/bin/env python3
"""
Analyze comment density in TypeScript/JavaScript files to identify potentially orphaned comments.
"""

import os
import re
from collections import defaultdict
from pathlib import Path

def count_comments_and_analyze(filepath):
    """Count comments and analyze patterns in a file"""
    try:
        with open(filepath, 'r', encoding='utf-8', errors='ignore') as f:
            content = f.read()
            lines = content.split('\n')
    except Exception as e:
        return None
    
    total_lines = len(lines)
    comment_lines = 0
    comment_types = defaultdict(int)
    suspicious_patterns = []
    
    in_block_comment = False
    
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        
        # Handle block comments
        if in_block_comment:
            comment_lines += 1
            comment_types['block'] += 1
            if '*/' in stripped:
                in_block_comment = False
            continue
        
        # Check for line comments (excluding shebangs and directives)
        if stripped.startswith('//'):
            # Skip ESLint/TS directives
            if not any(directive in stripped for directive in [
                'eslint', 'tslint', 'region', 'endregion', 'TODO', 'FIXME', 'NOTE',
                'WARNING', 'XXX', 'HACK', 'BUG', 'PERF',
                '@ts-', 'import', 'require', 'export'
            ]):
                comment_lines += 1
                comment_types['line'] += 1
                # Check for orphaned comment patterns
                if stripped in ['//', '// TODO', '// FIXME', '//']:
                    suspicious_patterns.append(f"Line {i}: Empty or minimal comment")
            else:
                comment_lines += 1
                comment_types['directives'] += 1
        
        # Check for block comments
        elif stripped.startswith('/*') and not stripped.startswith('/**'):
            comment_lines += 1
            comment_types['block'] += 1
            if '*/' not in stripped:
                in_block_comment = True
        
        # Check for JSDoc comments
        elif stripped.startswith('/**'):
            comment_lines += 1
            comment_types['jsdoc'] += 1
            if '*/' not in stripped:
                in_block_comment = True
        
        # Check for HTML comments or special markers
        elif stripped.startswith('//!') or stripped.startswith('//!'):
            comment_lines += 1
            comment_types['html_style'] += 1
        
        # Check for triple-slash directives
        elif stripped.startswith('///'):
            comment_lines += 1
            comment_types['triple_slash'] += 1
    
    return {
        'file': str(filepath),
        'total_lines': total_lines,
        'comment_lines': comment_lines,
        'comment_types': dict(comment_types),
        'suspicious_patterns': suspicious_patterns
    }

def main():
    """Main analysis function"""
    base_dir = Path('/Users/prismdata/Documents/entec/arch_group/IntelliStudio')
    
    # Find all TS and JS files
    results = []
    for file_path in base_dir.rglob('src/vs/**/*.ts'):
        results.append(count_comments_and_analyze(file_path))
    
    for file_path in base_dir.rglob('src/vs/**/*.js'):
        results.append(count_comments_and_analyze(file_path))
    
    # Filter for files with meaningful content
    significant_files = []
    for result in results:
        if result and result['total_lines'] > 50 and result['comment_lines'] > 5:
            ratio = result['comment_lines'] / result['total_lines']
            result['ratio'] = ratio
            result['code_lines'] = result['total_lines'] - result['comment_lines']
            significant_files.append(result)
    
    # Sort by comment ratio descending
    significant_files.sort(key=lambda x: x['ratio'], reverse=True)
    
    # Print results
    print("=" * 100)
    print("TOP FILES WITH HIGHEST COMMENT DENSITY")
    print("=" * 100)
    print(f"{'File':<75} {'Ratio':>8} {'Comments':>10} {'Total':>8} {'Code':>8}")
    print("-" * 100)
    
    for f in significant_files[:50]:
        filename = f['file'][len('/Users/prismdata/Documents/entec/arch_group/IntelliStudio'):]
        print(f"{filename:<75} {f['ratio']*100:>7.2f}% {f['comment_lines']:>10} {f['total_lines']:>8} {f['code_lines']:>8}")
    
    print("\n" + "=" * 100)
    print("FILES WITH ABNORMALLY HIGH COMMENT TO CODE RATIOS (>50%)")
    print("=" * 100)
    
    high_ratio_files = [f for f in significant_files if f['ratio'] > 0.5]
    for f in high_ratio_files[:30]:
        filename = f['file'][len('/Users/prismdata/Documents/entec/arch_group/IntelliStudio'):]
        print(f"\n{filename}")
        print(f"  Comment Ratio: {f['ratio']*100:.2f}%")
        print(f"  Comment Lines: {f['comment_lines']}")
        print(f"  Code Lines: {f['code_lines']}")
        print(f"  Total Lines: {f['total_lines']}")
        if f['comment_types']:
            print(f"  Comment Types: {f['comment_types']}")

if __name__ == '__main__':
    main()
