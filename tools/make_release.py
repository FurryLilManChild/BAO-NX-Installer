#!/usr/bin/env python3
"""bao-nx-installer: fills release/ from the port's tree for one build of its NRO (renut_nx_ultimate_installer's tool,
rewritten on 2026-12-22 for a game whose shaders are all in its Unreal Engine 3 packages).

  python tools/make_release.py --port <bao-nx> --nro <NRO> --game <disc 1's folder> --update <the title update's folder>
      --records <shader_records.json> --variants <deko3d_prepare.txt>
      [--file <src>[:<name>] ...] [--version 0.5.0]

Writes into release/:
  <game.json "nro">     the NRO (built with -DBANJO_RENUT_RELEASE_SHADERS=ON: no game shader in it; the page makes them)
  shader_common.h       the translator's header, from the port (app/thirdparty/reblue-XenosRecomp)
  shader_records.json   where each shader sits in the player's files (positions and hashes: lib/ue3.js)
  variants.txt          the shader variants the page compiles; in the package as deko3d_prepare.txt
  <name>                each --file (the settings file, the player's README, the licenses)
  manifest.json         the program's SHA-256 (game.json "xex"), the NRO's and every file's, the game's files with their
                        sizes, the title update's files
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REL = os.path.join(HERE, 'release')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', required=True)
    ap.add_argument('--nro', required=True)
    ap.add_argument('--game', required=True)
    ap.add_argument('--edition', default='Xbox 360 disc')
    ap.add_argument('--version', default='1.0.0')
    ap.add_argument('--records', required=True, help="the port's tools/bao_shader_records.py output")
    ap.add_argument('--variants', required=True, help='deko3d_prepare.txt: the shader variants the recorded play used')
    ap.add_argument('--more-variants', default=None,
                    help='further variants the page compiles, not prepared at every start (stand-ins, predicted ones)')
    ap.add_argument('--file', action='append', default=[])
    ap.add_argument('--update', default=None, help='the title update, extracted (default.xexp and its data files)')
    ap.add_argument('--append', action='store_true', help='add this build to the manifest (another edition of the game)')
    a = ap.parse_args()
    game_cfg = json.load(open(os.path.join(HERE, 'game.json'), encoding='utf-8'))
    os.makedirs(REL, exist_ok=True)

    # the build: default.xex and the NRO
    xex = open(os.path.join(a.game, game_cfg.get('xex', 'default.xex')), 'rb').read()
    build = {'edition': a.edition, 'xex_sha256': sha256(xex), 'nro': game_cfg['nro']}
    nro = open(a.nro, 'rb').read()
    shutil.copyfile(a.nro, os.path.join(REL, game_cfg['nro']))
    build['nro_sha256'] = sha256(nro)
    # 2026-11-18: the game's files, which the page checks the player's copy against (tools/game_files.py)
    from game_files import game_files
    build['game_files'] = game_files(a.game, game_cfg.get('skip', []))
    print(f'game files: {len(build["game_files"])}, {sum(build["game_files"].values()):,} bytes')
    if a.update:  # blur-nx (2026-11-18): the title update the player gives too (lib/update.js)
        # bao-nx-installer (2026-12-22): game.json's "update" names its folder for this disc and its program patch
        cfg = game_cfg['update']
        name = cfg.get('xexp', 'default.xexp')
        root = os.path.join(a.update, *cfg.get('root', '').strip('/').split('/'))
        files = {k: v for k, v in game_files(root).items() if k.lower() != name.lower()}
        build['update'] = {'root': cfg.get('root', ''), 'xexp': name,
                           'xexp_sha256': sha256(open(os.path.join(root, name), 'rb').read()), 'files': files}
        print(f'title update: {name} {build["update"]["xexp_sha256"][:16]}, {len(files)} other files')
        # a game folder made for the port's own builds holds the update's patches beside the programs; no disc has them
        for k in [k for k in build['game_files'] if k.lower() == name.lower() or
                  ('/' not in k and k.lower().endswith('.xexp') and k.lower() in {f.lower() for f in files})]:
            del build['game_files'][k]
            print(f"game files: {k} left out (the title update's)")

    # the shaders (bao-nx-installer, 2026-12-22): every one is in the game's packages or a DLC's, where
    # release/shader_records.json (the port's tools/bao_shader_records.py) says (lib/ue3.js)
    files = []
    if game_cfg.get('shaders'):
        records = json.load(open(a.records, encoding='utf-8'))
        shutil.copyfile(a.records, os.path.join(REL, 'shader_records.json'))
        chain = hashlib.sha256()  # the tools that make the shaders: another set does not go on from a kept run
        for d, names in (('wasm', ['renut_hlsl.wasm', 'dxc_web.wasm', 'spirv_cross.wasm', 'uam.wasm', 'zstd.wasm']),
                         ('py', sorted(n for n in os.listdir(os.path.join(HERE, 'py')) if n.endswith(('.py', '.txt'))))):
            for n in names:
                data = open(os.path.join(HERE, d, n), 'rb').read()
                chain.update(f'{d}/{n} {sha256(data if d == "wasm" else data.replace(bytes([13]), b""))}\n'.encode())
        common = os.path.join(a.port, 'app', 'thirdparty', 'reblue-XenosRecomp', 'XenosRecomp', 'shader_common.h')
        shutil.copyfile(common, os.path.join(REL, 'shader_common.h'))
        # the variants the recorded play used (the port's deko3d_variant_cache.py --export-variants): the page compiles
        # them, and the console makes them ready before the game (deko3d_prepare.txt, one of the package's files)
        lines = [x for x in open(a.variants, encoding='utf-8').read().splitlines() if x.strip()]
        with open(os.path.join(REL, 'variants.txt'), 'w', encoding='utf-8', newline='\n') as f:
            f.write('\n'.join(lines) + '\n')
        build['variants_sha256'] = sha256(open(os.path.join(REL, 'variants.txt'), 'rb').read())
        files.append({'path': 'deko3d_prepare.txt', 'source': 'variants.txt', 'with_cache': True})
        if a.more_variants:
            known = set(lines)
            more = sorted({x for x in open(a.more_variants, encoding='utf-8').read().splitlines() if x.strip()} - known)
            with open(os.path.join(REL, 'variants_more.txt'), 'w', encoding='utf-8', newline='\n') as f:
                f.write('\n'.join(more) + '\n')
            build['variants_more_sha256'] = sha256(open(os.path.join(REL, 'variants_more.txt'), 'rb').read())
            print(f'further variants: {len(more)}')
        for n in ('build.js', 'glsl_job.js', 'py.js', 'uam.js', 'variants.js'):
            chain.update(sha256(open(os.path.join(HERE, 'lib', n), 'rb').read().replace(bytes([13]), b'')).encode())
        chain.update(sha256(open(os.path.join(HERE, 'release', 'shader_common.h'), 'rb').read()).encode())
        chain.update((build['variants_sha256'] + build.get('variants_more_sha256', '')).encode())
        build['shaders'] = {'records_sha256': sha256(open(a.records, 'rb').read()), 'count': records['count'],
                            'chain': chain.hexdigest()}
        for g in records['groups']:
            print(f'shaders: {g["shaders"]} in {g["dlc"] or "the game"}')
        print(f'variants: {len(lines)}')

    # the release files
    for spec in a.file:
        # <src>[:<name>]: the name after the last ':', unless that ':' is a Windows drive's (blur-nx, 2026-11-18)
        src, sep, name = spec.rpartition(':')
        if not sep or len(src) < 2 or '/' in name or os.sep in name:
            src, name = spec, ''
        name = name or os.path.basename(src)
        shutil.copyfile(src, os.path.join(REL, name))
        files.append({'path': name, 'source': name})
    for f in files:
        f['sha256'] = sha256(open(os.path.join(REL, f['source']), 'rb').read())
    build['files'] = files
    path = os.path.join(REL, 'manifest.json')
    manifest = {'version': a.version, 'builds': []}
    if a.append and os.path.exists(path):
        manifest = json.load(open(path, encoding='utf-8'))
        manifest['builds'] = [b for b in manifest['builds'] if b['xex_sha256'] != build['xex_sha256']]
    manifest['version'] = a.version
    if game_cfg.get('shaders'):
        manifest['shader_common_sha256'] = sha256(open(os.path.join(REL, 'shader_common.h'), 'rb').read())
    manifest['builds'].append(build)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(manifest, f, indent=2)
        f.write('\n')
    for n in sorted(os.listdir(REL)):
        print(f'  {n:24} {os.path.getsize(os.path.join(REL, n)):>12,} bytes')
    print(f'manifest.json: {len(manifest["builds"])} build(s), default.xex {build["xex_sha256"][:16]}, version {a.version}')


if __name__ == '__main__':
    main()
