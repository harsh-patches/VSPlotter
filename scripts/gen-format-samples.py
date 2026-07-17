#!/usr/bin/env python3
"""Generate media/data/sample.parquet and sample.h5 (requires pyarrow, h5py, numpy)."""
import os
root = os.path.join(os.path.dirname(__file__), '..', 'media', 'data')
os.makedirs(root, exist_ok=True)
import pyarrow as pa, pyarrow.parquet as pq
import h5py, numpy as np
table = pa.table({'x': [0,1,2,3,4], 'y': [0.0,1.1,2.2,3.3,4.4], 'label': list('abcde')})
pq.write_table(table, os.path.join(root, 'sample.parquet'))
with h5py.File(os.path.join(root, 'sample.h5'), 'w') as f:
    g = f.create_group('run')
    g.create_dataset('signals', data=np.array([[0,0.],[1,1.1],[2,2.2],[3,3.3],[4,4.4]]))
    dt = np.dtype([('t','f8'),('v','f8')])
    g.create_dataset('compound', data=np.array([(0,0),(1,1.5),(2,3.0)], dtype=dt))
print('wrote', root)
