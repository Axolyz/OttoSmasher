// Planar float32 input/output, one deterministic instance per independent piece.
#define PY_SSIZE_T_CLEAN
#define NOMINMAX
#include <Python.h>
#include <climits>
#include "signalsmith-stretch.h"

static PyObject *stretch(PyObject *, PyObject *args) {
    Py_buffer src{}, dst{};
    int channels, rate;
    if (!PyArg_ParseTuple(args, "y*w*ii", &src, &dst, &channels, &rate)) return nullptr;
    const char *error = nullptr;
    if (channels < 1 || channels > 2 || rate < 100 || rate > 768000 ||
        src.len % (channels*sizeof(float)) || dst.len % (channels*sizeof(float)) ||
        src.len > INT_MAX || dst.len > INT_MAX || std::min(src.len, dst.len) < 64*channels*4) {
        error = "invalid stretch buffer";
    } else {
        int n = int(src.len/(channels*sizeof(float))), m = int(dst.len/(channels*sizeof(float)));
        const float *in[] = {static_cast<float *>(src.buf), static_cast<float *>(src.buf) + n};
        float *out[] = {static_cast<float *>(dst.buf), static_cast<float *>(dst.buf) + m};
        Py_BEGIN_ALLOW_THREADS
        try {
            signalsmith::stretch::SignalsmithStretch<float> engine(0);
            // exact() needs room for both analysis and synthesis latency, even on short bridges.
            int block = std::min({int(rate*0.12), n/2, m/2});
            engine.configure(channels, block, block/4);
            if (!engine.exact(in, n, out, m)) error = "insufficient stretch context";
        } catch (...) {
            error = "Signalsmith Stretch processing failed";
        }
        Py_END_ALLOW_THREADS
    }
    PyBuffer_Release(&src);
    PyBuffer_Release(&dst);
    if (error) return PyErr_Format(PyExc_RuntimeError, "%s", error);
    Py_RETURN_NONE;
}
static PyMethodDef methods[] = {{"stretch", stretch, METH_VARARGS, nullptr}, {nullptr}};
static PyModuleDef module = {PyModuleDef_HEAD_INIT, "_stretch", nullptr, -1, methods};
PyMODINIT_FUNC PyInit__stretch() { return PyModule_Create(&module); }
