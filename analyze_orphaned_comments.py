#!/usr/bin/env python3
"""
Analyze files for potentially orphaned/disconnected comments.
"""

import os
import re
from pathlib import Path

def find_suspicious_comment_patterns(filepath):
    """Find patterns that might indicate orphaned comments"""
    try:
        with open(filepath, 'r', encoding='utf-8', errors='ignore') as f:
            lines = f.readlines()
    except:
        return []
    
    suspicious = []
    
    # Patterns that might indicate orphaned comments
    patterns = {
        'empty_line_comments': [r'^\s*//\s*$', r'^\s*//\s*$'],
        'incomplete_thoughts': [
            r'^\s*//\s*TODO\s*$',
            r'^\s*//\s*FIXME\s*$',
            r'^\s*//\s*XXX\s*$',
            r'^\s*//\s*NOTE\s*$',
        ],
        'standalone_markers': [
            r'^\s*\/\/\s*----------',
            r'^\s*\/\/\s*---',
            r'^\s*\/\/\s*\*+',
        ],
        'orphaned_block': [
            r'^\s*/\*\s*$',
            r'^\s*/\*\*\s*$',
        ],
        'generic_comments': [
            r'^\s*//\s*$',
            r'^\s*//',
        ]
    }
    
    # Check for comments with no code following
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        
        # Check for line comments
        if line.startswith('//') and not any(d in line for d in ['TODO', 'FIXME', 'NOTE', 'WARNING', 'HACK', 'BUG', '@ts-ignore', 'eslint', 'tslint']):
            # Check if this is a standalone comment (not describing following code)
            # Look at next few lines
            next_lines = []
            for j in range(i+1, min(i+5, len(lines))):
                next_line = lines[j].strip()
                if next_line and not next_line.startswith('//') and not next_line.startswith('/*'):
                    next_lines.append(next_line)
                    break
            
            if not next_lines:
                # Check if next non-empty line is very far away or is a closing block
                suspicious.append({
                    'type': 'potentially_orphaned',
                    'line': i + 1,
                    'content': line[:80]
                })
        
        # Check for block comments that might be standalone
        elif line.startswith('/*') and '*/' not in line:
            # Check if there's actual code after this block
            block_end = i
            for j in range(i, len(lines)):
                if '*/' in lines[j]:
                    block_end = j
                    break
            
            if block_end < len(lines) - 1:
                next_code_found = False
                for k in range(block_end + 1, min(block_end + 5, len(lines))):
                    next_line = lines[k].strip()
                    if next_line and not next_line.startswith('//') and not next_line.startswith('/*'):
                        if next_line in ['}', '];', ');', '', ']']:
                            continue
                        next_code_found = True
                        break
                
                if not next_code_found:
                    suspicious.append({
                        'type': 'possibly_standalone_block',
                        'line': i + 1,
                        'content': line[:80]
                    })
        
        i += 1
    
    return suspicious

def analyze_comment_connectivity(filepath):
    """Analyze how well comments connect to code"""
    try:
        with open(filepath, 'r', encoding='utf-8', errors='ignore') as f:
            lines = f.readlines()
    except:
        return None
    
    total_lines = len(lines)
    if total_lines < 100:
        return None
    
    comment_lines = 0
    code_lines = 0
    doc_comments = 0
    inline_comments = 0
    
    in_block = False
    
    for i, line in enumerate(lines):
        stripped = line.strip()
        
        if in_block:
            comment_lines += 1
            if '*/' in stripped:
                in_block = False
            continue
        
        if stripped.startswith('//'):
            comment_lines += 1
            inline_comments += 1
        elif stripped.startswith('/*') or stripped.startswith('/**'):
            comment_lines += 1
            doc_comments += 1
            if '*/' not in stripped:
                in_block = True
        elif stripped and not stripped.startswith('#'):
            code_lines += 1
    
    ratio = comment_lines / total_lines if total_lines > 0 else 0
    connectivity_ratio = doc_comments / comment_lines if comment_lines > 0 else 0
    
    return {
        'file': filepath,
        'total_lines': total_lines,
        'comment_lines': comment_lines,
        'code_lines': code_lines,
        'comment_ratio': ratio,
        'connectivity_ratio': connectivity_ratio,
        'doc_comments': doc_comments,
        'inline_comments': inline_comments
    }

def main():
    base_dir = Path('/Users/prismdata/Documents/entec/arch_group/IntelliStudio')
    
    # Files to analyze
    ts_files = list(base_dir.rglob('src/vs/**/*.ts'))
    js_files = list(base_dir.rglob('src/vs/**/*.js'))
    
    # Analyze for suspicious patterns
    print("=" * 100)
    print("ANALYZING FOR SUSPICIOUS COMMENT PATTERNS")
    print("=" * 100)
    
    files_with_suspicious = []
    for file_path in ts_files + js_files:
        suspicious = find_suspicious_comment_patterns(file_path)
        if suspicious:
            files_with_suspicious.append({
                'file': str(file_path),
                'suspicious': suspicious
            })
    
    print(f"\nFound {len(files_with_suspicious)} files with suspicious comment patterns")
    print("\nTop 20 files by suspicious comment count:")
    
    files_with_suspicious.sort(key=lambda x: len(x['suspicious']), reverse=True)
    
    for f in files_with_suspicious[:20]:
        print(f"\n{f['file']}")
        print(f"  Suspicious patterns: {len(f['suspicious'])}")
        for s in f['suspicious'][:5]:
            print(f"    Line {s['line']}: {s['type']} - {s['content']}")

if __name__ == '__main__':
    main()
